/**
 * Ticket Integration Refund Transaction Service (2-Phase Atomic + Idempotent)
 * Extracted from routes/ticketIntegration.ts (Tahap 5.5)
 */

import crypto from 'crypto';
import { executeQuery, runTransaction } from '../../db/database';
import { ActivityDetailInput, ActivityLogService } from '../../services/activityLogService';
import { CableStockService, computeRollStatus, fromCm, toCm } from '../../services/cableStockService';
import { normalizeModeStok } from '../../services/catalogService';
import { StockService } from '../../services/stockService';
import { demoModeSqlPredicate, getActiveDemoFlag, isDemoModeEnabled } from '../../utils/demoMode';
import { toMysqlUtcDatetime } from '../../utils/timezone';
import {
  type ApiKeyRecord,
  TicketApiError,
  type TicketConsumptionRow,
  VALID_ITEM_CONDITIONS,
  findIdempotencyRecord,
  getStockInTx,
  resolveActiveBoxInTx,
  resolveDefaultActiveBoxInTx,
  toTicketError,
  withTicketLock
} from './shared';
import type { LockedProdukRow, LockedSnItemRow } from './consumeService';

export interface RefundInput {
  ticketId: string;
  ticketTitle?: string;
  reason?: string;
  systemName?: string;
  technicianName?: string;
  boxKode?: string;
  items: Array<{
    sku?: string;
    kode_id?: string;
    quantity?: number | string;
    qty?: number | string;
    boxKode?: string;
    boxId?: string;
    condition?: string;
  }>;
}

type PlannedRefundOp =
  | {
      kind: 'SN_SINGLE';
      item: LockedSnItemRow;
      boxToRestore: { id: string; kode: string };
      targetCondition: string;
    }
  | {
      kind: 'SN_PRODUCT_FROM_ORIGIN';
      sku: string;
      qty: number;
      produk: LockedProdukRow;
      itemsToRestore: Array<{ item: LockedSnItemRow; boxTarget: { id: string; kode: string } }>;
      targetCondition: string;
    }
  | {
      kind: 'ROLL_METER';
      sku: string;
      meters: number;
      produk: LockedProdukRow;
      explicitBox: { id: string; kode: string } | null;
      targetCondition: string;
    }
  | {
      kind: 'QUANTITY';
      sku: string;
      qty: number;
      produk: LockedProdukRow;
      targetBox: { id: string; kode: string };
      targetCondition: string;
    };

export async function executeTicketRefund(
  input: RefundInput,
  ctx: {
    source: 'WEBHOOK' | 'SIMULATOR';
    keyRecord?: ApiKeyRecord;
    actorUser?: { id: string; name: string };
  }
) {
  const cleanTicketId = String(input.ticketId || '').trim();
  const cleanReason = String(input.reason || input.ticketTitle || 'Pembatalan / pengembalian stok tiket eksternal').trim();
  const cleanSystemName = String(
    input.systemName || ctx.keyRecord?.system_name || (ctx.source === 'SIMULATOR' ? 'Simulator Integrasi' : 'Sistem Tiket')
  ).trim();
  const cleanTechnician = String(input.technicianName || ctx.actorUser?.name || 'Teknisi Lapangan Tiket').trim();
  const defaultBoxRaw = input.boxKode ? String(input.boxKode).trim() : '';

  if (!cleanTicketId || !Array.isArray(input.items) || input.items.length === 0) {
    throw new TicketApiError(
      400,
      'VALIDATION_ERROR',
      'Payload refund tidak lengkap. Wajib menyertakan ticketId dan array items [{ sku, quantity }].'
    );
  }

  const normalizedRefundItems = input.items.map((reqIt) => {
    const sku = String(reqIt?.sku || reqIt?.kode_id || '').trim();
    const rawQtyVal = reqIt?.quantity !== undefined ? reqIt.quantity : reqIt?.qty;
    const qtyNum = rawQtyVal === undefined ? 1 : Number(rawQtyVal);
    const conditionRaw = String(reqIt?.condition || 'Baik').trim();
    const targetCondition = VALID_ITEM_CONDITIONS.has(conditionRaw) ? conditionRaw : '';
    if (!targetCondition) {
      throw new TicketApiError(
        400,
        'VALIDATION_ERROR',
        `Kondisi "${conditionRaw}" tidak valid. Gunakan: Baru, Baik, Perlu Perbaikan, atau Rusak.`
      );
    }
    if (
      !sku ||
      rawQtyVal === null ||
      rawQtyVal === '' ||
      !Number.isFinite(qtyNum) ||
      qtyNum <= 0
    ) {
      throw new TicketApiError(
        400,
        'VALIDATION_ERROR',
        `Item refund ${JSON.stringify(reqIt)} tidak valid. SKU/Kode dan kuantitas (> 0) wajib diisi.`
      );
    }
    return {
      sku,
      qty: qtyNum,
      targetCondition,
      requestedBoxRaw: String(reqIt?.boxKode || reqIt?.boxId || defaultBoxRaw || '').trim()
    };
  });

  return await withTicketLock(`REFUND::${cleanTicketId.toUpperCase()}`, async () => {
    let originProcessedItems: Array<{
      sku?: string;
      boxKode?: string | null;
      itemCodes?: string[];
    }> = [];
    const showDemo = await isDemoModeEnabled();
    const consumptionRows = await executeQuery<TicketConsumptionRow>(
      `SELECT * FROM ticket_consumptions WHERE UPPER(ticket_id) = UPPER(?)${demoModeSqlPredicate(undefined, showDemo)} LIMIT 1`,
      [cleanTicketId]
    );
    const originRecord = consumptionRows?.[0] || (await findIdempotencyRecord('CONSUME', cleanTicketId));
    if (originRecord) {
      try {
        const parsedOrigin = JSON.parse(originRecord.response_json);
        if (Array.isArray(parsedOrigin?.processedItems)) {
          originProcessedItems = parsedOrigin.processedItems;
        }
      } catch {
        originProcessedItems = [];
      }
    }

    return await runTransaction(async (conn) => {
      const existingRefund = await findIdempotencyRecord('REFUND', cleanTicketId, conn);
      if (existingRefund) {
        let parsed: Record<string, unknown> = {};
        try {
          parsed = JSON.parse(existingRefund.response_json);
        } catch {
          parsed = {};
        }
        if (ctx.keyRecord?.id) {
          await conn.query('UPDATE api_keys SET last_used_at = CURRENT_TIMESTAMP WHERE id = ?', [ctx.keyRecord.id]);
        }
        return {
          ...parsed,
          ok: true,
          duplicate: true,
          ticketId: cleanTicketId,
          message: `Pengembalian stok tiket "${cleanTicketId}" sudah pernah diproses. Mengembalikan respons idempoten tanpa duplikasi stok.`,
          _idempotentReplay: true
        };
      }

      // PHASE 1 — Validate all refund items before mutating anything
      const showDemo = await isDemoModeEnabled();
      const plannedOps: PlannedRefundOp[] = [];
      const seenSnIds = new Set<string>();

      for (const itemSpec of normalizedRefundItems) {
        const { sku, qty, targetCondition, requestedBoxRaw } = itemSpec;
        const explicitBox = requestedBoxRaw ? await resolveActiveBoxInTx(conn, requestedBoxRaw) : null;

        // 1. Check physical SN kode_id
        const itemRows = (await conn.query(
          `SELECT i.*, b.kode AS kode_box, p.nama AS nama_produk, p.mode_stok, p.kategori_barang, p.tipe_stok
           FROM item i
           JOIN box b ON i.box_id = b.id
           JOIN produk p ON i.produk_id = p.id
           WHERE TRIM(UPPER(i.kode_id)) = TRIM(UPPER(?))${demoModeSqlPredicate('i', showDemo)}${demoModeSqlPredicate('p', showDemo)}
           FOR UPDATE OF i`,
          [sku]
        )) as LockedSnItemRow[];
        const itemRow = itemRows?.[0];

        if (itemRow) {
          if (qty !== 1) {
            throw new TicketApiError(
              400,
              'SERIAL_QUANTITY_INVALID',
              `SKU "${sku}" adalah Serial Number unit tunggal. Kuantitas refund wajib bernilai 1.`
            );
          }
          if (itemRow.status !== 'keluar' || seenSnIds.has(itemRow.id)) {
            throw new TicketApiError(
              409,
              'OUT_OF_STOCK',
              `Item "${sku}" berstatus "${itemRow.status}" (bukan keluar) sehingga tidak dapat direfund.`
            );
          }
          seenSnIds.add(itemRow.id);
          plannedOps.push({
            kind: 'SN_SINGLE',
            item: itemRow,
            boxToRestore: explicitBox || { id: itemRow.box_id, kode: itemRow.kode_box || 'BOX' },
            targetCondition
          });
          continue;
        }

        // 2. Match product SKU
        const produkRows = (await conn.query(
          `SELECT p.id, p.nama, p.nama as produk_nama, p.prefix_id, p.mode_stok, p.sumber_id, p.roll_length_default, p.is_demo, p.tipe_stok
           FROM produk p
           WHERE p.aktif = 1${demoModeSqlPredicate('p', showDemo)}
             AND (
               TRIM(UPPER(p.prefix_id)) = TRIM(UPPER(?))
               OR CONCAT('PROD-', p.id) = TRIM(UPPER(?))
               OR CONCAT('', p.id) = TRIM(?)
               OR TRIM(UPPER(p.nama)) = TRIM(UPPER(?))
             )
           LIMIT 1
           FOR UPDATE`,
          [sku, sku, sku, sku]
        )) as LockedProdukRow[];

        const matchedProduk = produkRows?.[0];
        if (!matchedProduk) {
          throw new TicketApiError(
            404,
            'SKU_NOT_FOUND',
            `SKU / Produk "${sku}" tidak ditemukan di master katalog.`
          );
        }

        const prodName = matchedProduk.nama || matchedProduk.produk_nama || sku;

        if (matchedProduk.mode_stok === 'roll_meter') {
          plannedOps.push({
            kind: 'ROLL_METER',
            sku,
            meters: fromCm(toCm(qty)),
            produk: matchedProduk,
            explicitBox,
            targetCondition
          });
          continue;
        }

        const originHint = originProcessedItems.find(
          op =>
            String(op.sku || '').toUpperCase() === sku.toUpperCase() ||
            String(op.sku || '').toUpperCase() === String(matchedProduk.prefix_id || '').toUpperCase() ||
            String(op.sku || '').toUpperCase() === `PROD-${matchedProduk.id}`
        );

        if (matchedProduk.mode_stok !== 'jumlah') {
          const trackedCodes = originHint?.itemCodes || [];
          if (trackedCodes.length < qty) {
            throw new TicketApiError(
              400,
              'SERIAL_REQUIRED',
              `Produk "${prodName}" menggunakan Serial Number (serial). Sertakan kode_id / SN spesifik per unit untuk refund.`
            );
          }
          const codesToRestore = trackedCodes.slice(0, qty);
          const itemsToRestore: Array<{ item: LockedSnItemRow; boxTarget: { id: string; kode: string } }> = [];
          for (const snCode of codesToRestore) {
            const snRows = (await conn.query(
              `SELECT i.*, b.kode AS kode_box, p.nama AS nama_produk, p.mode_stok, p.kategori_barang, p.tipe_stok
               FROM item i
               JOIN box b ON i.box_id = b.id
               JOIN produk p ON i.produk_id = p.id
               WHERE TRIM(UPPER(i.kode_id)) = TRIM(UPPER(?))${demoModeSqlPredicate('i', showDemo)}${demoModeSqlPredicate('p', showDemo)}
               FOR UPDATE OF i`,
              [snCode]
            )) as LockedSnItemRow[];
            const snItem = snRows?.[0];
            if (!snItem || snItem.status !== 'keluar' || seenSnIds.has(snItem.id)) {
              throw new TicketApiError(
                409,
                'OUT_OF_STOCK',
                `Unit SN "${snCode}" dari tiket asal tidak lagi berstatus keluar.`
              );
            }
            seenSnIds.add(snItem.id);
            itemsToRestore.push({
              item: snItem,
              boxTarget: explicitBox || { id: snItem.box_id, kode: snItem.kode_box || 'BOX' }
            });
          }
          plannedOps.push({
            kind: 'SN_PRODUCT_FROM_ORIGIN',
            sku,
            qty,
            produk: matchedProduk,
            itemsToRestore,
            targetCondition
          });
          continue;
        }

        // Mode jumlah (non-SN)
        if (!Number.isInteger(qty)) {
          throw new TicketApiError(
            400,
            'VALIDATION_ERROR',
            `SKU "${sku}" menggunakan mode kuantitas unit dan wajib bernilai bilangan bulat (> 0).`
          );
        }
        let targetBox = explicitBox;
        if (!targetBox && originHint?.boxKode) {
          const firstOriginBox = String(originHint.boxKode).split(',')[0].trim();
          if (firstOriginBox) {
            targetBox = await resolveActiveBoxInTx(conn, firstOriginBox).catch(() => null);
          }
        }
        if (!targetBox) {
          const prodItems = await StockService.getItemsByProduk(matchedProduk.id);
          const firstExistingSj = prodItems.stokJumlah[0];
          if (firstExistingSj?.box_id) {
            targetBox = { id: firstExistingSj.box_id, kode: firstExistingSj.box_kode || firstExistingSj.box_id };
          }
        }
        if (!targetBox) {
          targetBox = await resolveDefaultActiveBoxInTx(conn);
        }

        plannedOps.push({
          kind: 'QUANTITY',
          sku,
          qty,
          produk: matchedProduk,
          targetBox,
          targetCondition
        });
      }

      // PHASE 2 — Execute mutations & activity logs atomically
      const refunded: Array<{
        sku: string;
        name: string;
        refundedQty: number;
        remainingQty: number;
        unit: string;
        boxKode: string;
        condition: string;
        itemCodes?: string[];
      }> = [];
      const activityIds: string[] = [];

      const actorId = ctx.actorUser?.id || 'api-system';
      const recordedByNama =
        ctx.source === 'SIMULATOR'
          ? `${ctx.actorUser?.name || 'Admin'} (Simulator)`
          : cleanSystemName || ctx.keyRecord?.name || 'Sistem Tiket';

      const activeDemoFlag = showDemo ? 1 : 0;
      for (const op of plannedOps) {
        if (op.kind === 'ROLL_METER') {
          const prodName = op.produk.nama || op.produk.produk_nama || op.sku;
          const originTxs = (await conn.query(
            `SELECT * FROM transaksi WHERE external_ref = ? AND cable_produk_id = ? AND tx_status = 'AKTIF'${demoModeSqlPredicate(undefined, showDemo)}`,
            [cleanTicketId, op.produk.id]
          )) as Array<{ id: string; id_aktivitas?: string; requested_meters?: number; active_ticket_key?: string }>;

          let remRefundCm = toCm(op.meters);
          let totalOriginCm = 0;
          const originEntries: Array<{ id: string; transaction_id: string; item_id: string; meters: number }> = [];
          for (const otx of Array.isArray(originTxs) ? originTxs : []) {
            const entries = (await conn.query(
              'SELECT * FROM cable_usage_entries WHERE transaction_id = ?',
              [otx.id]
            )) as Array<{ id: string; transaction_id: string; item_id: string; meters: number }>;
            for (const ent of Array.isArray(entries) ? entries : []) {
              const mCm = toCm(Number(ent.meters || 0));
              if (mCm > 0) {
                totalOriginCm += mCm;
                originEntries.push(ent);
              }
            }
          }

          const nowUtcSql = toMysqlUtcDatetime(new Date());
          const restoredDetails: ActivityDetailInput[] = [];
          const restoredCodes: string[] = [];
          const restoredBoxes = new Set<string>();
          const negativeCueInserts: Array<{ itemId: string; meters: number }> = [];
          let restoredCmTotal = 0;

          const restoreRollByCm = async (itemId: string, requestCm: number): Promise<number> => {
            if (requestCm <= 0) return 0;
            const iRows = (await conn.query(
              `SELECT i.*, b.kode as kode_box FROM item i LEFT JOIN box b ON i.box_id = b.id WHERE i.id = ? FOR UPDATE OF i`,
              [itemId]
            )) as LockedSnItemRow[];
            const roll = iRows?.[0];
            if (!roll) return 0;
            const initCm = toCm(Number(roll.length_initial || 0));
            const curCm = toCm(Number(roll.length_remaining ?? 0));
            const nextCm = Math.min(initCm, Math.max(0, curCm + requestCm));
            const actualRestoredCm = nextCm - curCm;
            if (actualRestoredCm <= 0) return 0;
            const nextStatus = computeRollStatus(nextCm, initCm);
            const nextOpenedAt = nextStatus === 'UTUH' ? null : nowUtcSql;
            await conn.query(
              'UPDATE item SET length_remaining = ?, roll_status = ?, opened_at = ? WHERE id = ?',
              [fromCm(nextCm), nextStatus, nextOpenedAt, roll.id]
            );
            restoredCmTotal += actualRestoredCm;
            const rollBoxKode = roll.kode_box || (roll as any).box_kode;
            if (rollBoxKode) restoredBoxes.add(rollBoxKode);
            if (!restoredCodes.includes(roll.kode_id)) restoredCodes.push(roll.kode_id);
            restoredDetails.push({
              produk_id: op.produk.id,
              item_id: roll.id,
              kode_id: roll.kode_id,
              nama_snapshot: prodName,
              jumlah: fromCm(actualRestoredCm),
              status_sebelum: `${roll.roll_status || 'TERBUKA'} (${fromCm(curCm)} m)`,
              status_sesudah: `${nextStatus} (${fromCm(nextCm)} m)`
            });
            negativeCueInserts.push({ itemId: roll.id, meters: -fromCm(actualRestoredCm) });
            return actualRestoredCm;
          };

          if (originEntries.length > 0) {
            const isFullOriginRevert = remRefundCm >= totalOriginCm;
            for (const ent of [...originEntries].reverse()) {
              if (remRefundCm <= 0) break;
              const entCm = toCm(Number(ent.meters || 0));
              const wantCm = isFullOriginRevert ? entCm : Math.min(remRefundCm, entCm);
              const actual = await restoreRollByCm(ent.item_id, wantCm);
              remRefundCm -= actual > 0 ? actual : wantCm;
            }
            if (isFullOriginRevert) {
              for (const otx of originTxs) {
                await conn.query(
                  `UPDATE transaksi SET tx_status = 'DIBATALKAN', active_ticket_key = NULL WHERE id = ?`,
                  [otx.id]
                );
              }
            }
          }

          if (remRefundCm > 0) {
            const underCapRolls = (await conn.query(
              `SELECT i.*, b.kode as kode_box
               FROM item i
               LEFT JOIN box b ON i.box_id = b.id
               WHERE i.produk_id = ? AND i.status = 'aktif'${demoModeSqlPredicate('i', showDemo)}
               FOR UPDATE OF i`,
              [op.produk.id]
            )) as LockedSnItemRow[];
            const eligible = (Array.isArray(underCapRolls) ? underCapRolls : [])
              .filter(r => toCm(Number(r.length_remaining ?? 0)) < toCm(Number(r.length_initial || 0)))
              .sort((a, b) => Number(a.length_remaining || 0) - Number(b.length_remaining || 0));
            for (const r of eligible) {
              if (remRefundCm <= 0) break;
              const capCm = toCm(Number(r.length_initial || 0)) - toCm(Number(r.length_remaining ?? 0));
              const actual = await restoreRollByCm(r.id, Math.min(remRefundCm, capCm));
              remRefundCm -= actual;
            }
          }

          if (restoredCmTotal === 0 && remRefundCm > 0 && originEntries.length === 0) {
            const fallbackBox = op.explicitBox || (await resolveDefaultActiveBoxInTx(conn));
            const defaultLen = Number(op.produk.roll_length_default || fromCm(remRefundCm));
            const remLen = fromCm(remRefundCm);
            const initLen = Math.max(defaultLen, remLen);
            const itemId = `item-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
            const rawPref = (op.produk.prefix_id || `CBL-${op.produk.id}`).trim().replace(/-+$/, '');
            const rollKode = `${rawPref}-RET-${Date.now().toString().slice(-4)}`;
            const statusRoll = computeRollStatus(toCm(remLen), toCm(initLen));
            await conn.query(
              `INSERT INTO item (id, kode_id, produk_id, box_id, status, kondisi, catatan_kondisi, length_initial, length_remaining, roll_status, opened_at, is_demo)
               VALUES (?, ?, ?, ?, 'aktif', 'Baik', ?, ?, ?, ?, ?, ?)`,
              [
                itemId,
                rollKode,
                op.produk.id,
                fallbackBox.id,
                `Refund tiket ${cleanTicketId}`,
                initLen,
                remLen,
                statusRoll,
                statusRoll === 'UTUH' ? null : nowUtcSql,
                activeDemoFlag
              ]
            );
            restoredCmTotal += remRefundCm;
            restoredBoxes.add(fallbackBox.kode);
            restoredCodes.push(rollKode);
            restoredDetails.push({
              produk_id: op.produk.id,
              item_id: itemId,
              kode_id: rollKode,
              nama_snapshot: prodName,
              jumlah: remLen,
              status_sebelum: 'KELUAR',
              status_sesudah: `${statusRoll} (${remLen} m)`
            });
            negativeCueInserts.push({ itemId, meters: -remLen });
          }

          const finalRefundedMeters = fromCm(restoredCmTotal > 0 ? restoredCmTotal : toCm(op.meters));
          const summaryAfter = await CableStockService.getCableSummaryByProduk(op.produk.id, conn);
          const boxSummary = Array.from(restoredBoxes).join(', ') || op.explicitBox?.kode || 'ROLL-ASAL';

          const act = await ActivityLogService.recordActivity(
            {
              aksi: 'batal_pemakaian_kabel',
              pelaku_id: actorId,
              actor_id: actorId,
              actor_nama: cleanTechnician,
              recorded_by_id: actorId,
              recorded_by_nama: recordedByNama,
              tipe_mutasi: 'MASUK',
              reference_type: 'EXTERNAL_TICKET_REFUND',
              reference_number: cleanTicketId,
              recipient_destination: `${cleanTechnician} (${cleanSystemName})`,
              box_tujuan: boxSummary,
              cable_produk_id: op.produk.id,
              requested_meters: finalRefundedMeters,
              qty_total: Math.max(1, Math.round(finalRefundedMeters)),
              is_demo: Number(op.produk.is_demo || 0) === 1 ? 1 : 0,
              catatan: `Refund kabel ${cleanSystemName}: ${cleanReason} (+${finalRefundedMeters} m ke ${restoredCodes.join(', ') || 'roll asal'})`,
              details: restoredDetails
            },
            conn
          );

          for (const cue of negativeCueInserts) {
            const cueId = `cue-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
            await conn.query(
              `INSERT INTO cable_usage_entries (id, transaction_id, item_id, meters, created_at, is_demo)
               VALUES (?, ?, ?, ?, ?, ?)`,
              [cueId, act.transaksiId, cue.itemId, cue.meters, nowUtcSql, activeDemoFlag]
            );
          }

          if (act?.idAktivitas) activityIds.push(act.idAktivitas);

          refunded.push({
            sku: op.sku,
            name: prodName,
            refundedQty: finalRefundedMeters,
            remainingQty: summaryAfter.total_meter,
            unit: 'meter',
            boxKode: boxSummary,
            condition: op.targetCondition,
            itemCodes: restoredCodes
          });
        } else if (op.kind === 'SN_SINGLE') {
          await conn.query(
            "UPDATE item SET status = 'aktif', box_id = ?, kondisi = ?, catatan_kondisi = ? WHERE id = ?",
            [op.boxToRestore.id, op.targetCondition, `Refund tiket ${cleanTicketId}: ${cleanReason}`, op.item.id]
          );

          const nextStock = await getStockInTx(conn, op.item.produk_id);
          const itemName = op.item.nama_produk || op.item.produk_nama || op.item.kode_id;
          const act = await ActivityLogService.recordActivity(
            {
              aksi: 'tambah_item',
              pelaku_id: actorId,
              actor_id: actorId,
              actor_nama: cleanTechnician,
              recorded_by_id: actorId,
              recorded_by_nama: recordedByNama,
              tipe_mutasi: 'MASUK',
              reference_type: 'EXTERNAL_TICKET_REFUND',
              reference_number: cleanTicketId,
              recipient_destination: `${cleanTechnician} (${cleanSystemName})`,
              box_tujuan: op.boxToRestore.kode,
              qty_total: 1,
              is_demo: Number(op.item.is_demo || 0) === 1 ? 1 : 0,
              catatan: `Refund ${cleanSystemName}: ${cleanReason}`,
              details: [
                {
                  produk_id: op.item.produk_id,
                  item_id: op.item.id,
                  kode_id: op.item.kode_id,
                  nama_snapshot: itemName,
                  jumlah: 1,
                  status_sebelum: 'keluar',
                  status_sesudah: 'aktif'
                }
              ]
            },
            conn
          );

          if (act?.idAktivitas) activityIds.push(act.idAktivitas);

          refunded.push({
            sku: op.item.kode_id,
            name: itemName,
            refundedQty: 1,
            remainingQty: nextStock,
            unit: op.item.tipe_stok || 'unit',
            boxKode: op.boxToRestore.kode,
            condition: op.targetCondition,
            itemCodes: [op.item.kode_id]
          });
        } else if (op.kind === 'SN_PRODUCT_FROM_ORIGIN') {
          const restoredBoxKodes = new Set<string>();
          const restoredCodes: string[] = [];
          for (const entry of op.itemsToRestore) {
            await conn.query(
              "UPDATE item SET status = 'aktif', box_id = ?, kondisi = ?, catatan_kondisi = ? WHERE id = ?",
              [entry.boxTarget.id, op.targetCondition, `Refund tiket ${cleanTicketId}: ${cleanReason}`, entry.item.id]
            );
            restoredBoxKodes.add(entry.boxTarget.kode);
            restoredCodes.push(entry.item.kode_id);
          }

          const nextStock = await getStockInTx(conn, op.produk.id);
          const boxSummary = Array.from(restoredBoxKodes).join(', ');
          const prodName = op.produk.nama || op.produk.produk_nama || op.sku;

          const act = await ActivityLogService.recordActivity(
            {
              aksi: 'tambah_item',
              pelaku_id: actorId,
              actor_id: actorId,
              actor_nama: cleanTechnician,
              recorded_by_id: actorId,
              recorded_by_nama: recordedByNama,
              tipe_mutasi: 'MASUK',
              reference_type: 'EXTERNAL_TICKET_REFUND',
              reference_number: cleanTicketId,
              recipient_destination: `${cleanTechnician} (${cleanSystemName})`,
              box_tujuan: boxSummary,
              qty_total: op.qty,
              is_demo: Number(op.produk.is_demo || 0) === 1 ? 1 : 0,
              catatan: `Refund ${cleanSystemName}: ${cleanReason}`,
              details: [
                {
                  produk_id: op.produk.id,
                  item_id: null,
                  kode_id: op.produk.prefix_id || `PROD-${op.produk.id}`,
                  nama_snapshot: prodName,
                  jumlah: op.qty,
                  status_sebelum: 'keluar',
                  status_sesudah: 'aktif'
                }
              ]
            },
            conn
          );

          if (act?.idAktivitas) activityIds.push(act.idAktivitas);

          refunded.push({
            sku: op.sku,
            name: prodName,
            refundedQty: op.qty,
            remainingQty: nextStock,
            unit: op.produk.tipe_stok || 'unit',
            boxKode: boxSummary,
            condition: op.targetCondition,
            itemCodes: restoredCodes
          });
        } else {
          const sjExisting = (await conn.query(
            `SELECT jumlah FROM stok_jumlah WHERE produk_id = ? AND box_id = ?${demoModeSqlPredicate(undefined, showDemo)}`,
            [op.produk.id, op.targetBox.id]
          )) as Array<{ jumlah: number }>;

          if (sjExisting && sjExisting.length > 0) {
            await conn.query(
              `UPDATE stok_jumlah SET jumlah = jumlah + ? WHERE produk_id = ? AND box_id = ?${demoModeSqlPredicate(undefined, showDemo)}`,
              [op.qty, op.produk.id, op.targetBox.id]
            );
          } else {
            await conn.query(
              'INSERT INTO stok_jumlah (produk_id, box_id, jumlah, reserved_qty, is_demo) VALUES (?, ?, ?, 0, ?)',
              [op.produk.id, op.targetBox.id, op.qty, activeDemoFlag]
            );
          }

          const nextStock = await getStockInTx(conn, op.produk.id);
          const prodName = op.produk.nama || op.produk.produk_nama || op.sku;
          const act = await ActivityLogService.recordActivity(
            {
              aksi: 'tambah_item',
              pelaku_id: actorId,
              actor_id: actorId,
              actor_nama: cleanTechnician,
              recorded_by_id: actorId,
              recorded_by_nama: recordedByNama,
              tipe_mutasi: 'MASUK',
              reference_type: 'EXTERNAL_TICKET_REFUND',
              reference_number: cleanTicketId,
              recipient_destination: `${cleanTechnician} (${cleanSystemName})`,
              box_tujuan: op.targetBox.kode,
              qty_total: op.qty,
              is_demo: Number(op.produk.is_demo || 0) === 1 ? 1 : 0,
              catatan: `Refund ${cleanSystemName}: ${cleanReason}`,
              details: [
                {
                  produk_id: op.produk.id,
                  item_id: null,
                  kode_id: op.produk.prefix_id || `PROD-${op.produk.id}`,
                  nama_snapshot: prodName,
                  jumlah: op.qty,
                  status_sebelum: 'keluar',
                  status_sesudah: 'aktif'
                }
              ]
            },
            conn
          );

          if (act?.idAktivitas) activityIds.push(act.idAktivitas);

          refunded.push({
            sku: op.sku,
            name: prodName,
            refundedQty: op.qty,
            remainingQty: nextStock,
            unit: op.produk.tipe_stok || 'unit',
            boxKode: op.targetBox.kode,
            condition: op.targetCondition
          });
        }
      }

      if (ctx.keyRecord?.id) {
        await conn.query('UPDATE api_keys SET last_used_at = CURRENT_TIMESTAMP WHERE id = ?', [ctx.keyRecord.id]);
      }

      const resultPayload = {
        ok: true,
        duplicate: false,
        message: `Pengembalian stok otomatis untuk tiket "${cleanTicketId}" berhasil diproses.`,
        ticketId: cleanTicketId,
        reason: cleanReason,
        systemName: cleanSystemName,
        technicianName: cleanTechnician,
        source: ctx.source,
        activityIds,
        refundedItems: refunded
      };

      const idemId = `tidem-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
      await conn.query(
        `INSERT INTO ticket_idempotency (id, action_type, ticket_id, system_name, api_key_id, activity_ids_json, response_json, is_demo)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          idemId,
          'REFUND',
          cleanTicketId,
          cleanSystemName,
          ctx.keyRecord?.id || null,
          JSON.stringify(activityIds),
          JSON.stringify(resultPayload),
          activeDemoFlag
        ]
      );

      return {
        ...resultPayload,
        _idempotentReplay: false
      };
    });
  });
}

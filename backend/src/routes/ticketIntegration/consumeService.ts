/**
 * Ticket Integration Consume Transaction Service (2-Phase Atomic + Idempotent)
 * Extracted from routes/ticketIntegration.ts (Tahap 5.5)
 */

import crypto from 'crypto';
import { executeQuery, runTransaction } from '../../db/database';
import { ActivityDetailInput, ActivityLogService } from '../../services/activityLogService';
import { CableStockService, computeRollStatus, fromCm, toCm } from '../../services/cableStockService';
import { normalizeModeStok } from '../../services/catalogService';
import { WhatsappAlertService } from '../../services/whatsappAlertService';
import { demoModeSqlPredicate, getActiveDemoFlag, isDemoModeEnabled } from '../../utils/demoMode';
import {
  type ApiKeyRecord,
  TicketApiError,
  type TicketConsumptionRow,
  VALID_ITEM_CONDITIONS,
  findConsumptionIdempotencyInTx,
  findIdempotencyRecord,
  getStockInTx,
  isDuplicateEntryError,
  resolveActiveBoxInTx,
  toTicketError,
  withTicketLock
} from './shared';

export interface ConsumeInput {
  ticketId: string;
  ticketTitle: string;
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
  }>;
}

export interface LockedSnItemRow {
  id: string;
  kode_id: string;
  produk_id: number;
  box_id: string;
  status: string;
  kondisi?: string | null;
  roll_status?: string | null;
  length_initial?: number | null;
  length_remaining?: number | null;
  kode_box?: string;
  nama_produk?: string;
  produk_nama?: string;
  mode_stok?: string;
  tipe_stok?: string;
  is_demo?: boolean | number;
}

export interface LockedProdukRow {
  id: number;
  nama: string;
  produk_nama?: string;
  prefix_id?: string | null;
  mode_stok?: string;
  sumber_id?: string;
  roll_length_default?: number | null;
  is_demo?: boolean | number;
  tipe_stok?: string;
}

interface LockedStokJumlahRow {
  produk_id: number;
  box_id: string;
  jumlah: number;
  reserved_qty?: number;
  box_kode?: string;
}

type PlannedConsumeOp =
  | {
      kind: 'SN';
      sku: string;
      item: LockedSnItemRow;
    }
  | {
      kind: 'SN_AUTO_FIFO';
      sku: string;
      produk: LockedProdukRow;
      items: LockedSnItemRow[];
      targetBox: { id: string; kode: string } | null;
    }
  | {
      kind: 'ROLL_METER';
      sku: string;
      meters: number;
      produk: LockedProdukRow;
    }
  | {
      kind: 'QUANTITY';
      sku: string;
      qty: number;
      produk: LockedProdukRow;
      targetBox: { id: string; kode: string } | null;
      boxDeductions: Array<{ box_id: string; box_kode: string; take: number }>;
    };

function buildConsumptionReplayPayload(
  existing: TicketConsumptionRow,
  cleanTicketId: string
) {
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(existing.response_json);
  } catch {
    parsed = {};
  }
  return {
    ...parsed,
    ok: true,
    duplicate: true,
    ticketId: cleanTicketId,
    message: `Tiket "${cleanTicketId}" sudah pernah diproses sebelumnya. Mengembalikan respons idempoten tanpa memotong stok ulang.`,
    _idempotentReplay: true
  };
}

export async function executeTicketConsumption(
  input: ConsumeInput,
  ctx: {
    source: 'WEBHOOK' | 'SIMULATOR';
    keyRecord?: ApiKeyRecord;
    actorUser?: { id: string; name: string };
  }
) {
  const cleanTicketId = String(input.ticketId || '').trim();
  const cleanTicketTitle = String(input.ticketTitle || '').trim();
  const cleanSystemName = String(
    input.systemName || ctx.keyRecord?.system_name || (ctx.source === 'SIMULATOR' ? 'Simulator Integrasi' : 'Sistem Tiket')
  ).trim();
  const cleanTechnician = String(input.technicianName || ctx.actorUser?.name || 'Teknisi Lapangan Tiket').trim();
  const defaultRequestedBox = input.boxKode ? String(input.boxKode).trim() : '';

  if (!cleanTicketId || !cleanTicketTitle || !Array.isArray(input.items) || input.items.length === 0) {
    throw new TicketApiError(
      400,
      'VALIDATION_ERROR',
      'Payload tidak lengkap. Wajib menyertakan ticketId, ticketTitle, dan array items [{ sku, quantity }].'
    );
  }

  const normalizedItems = input.items.map((reqIt) => {
    const sku = String(reqIt?.sku || reqIt?.kode_id || '').trim();
    const rawQtyVal = reqIt?.quantity !== undefined ? reqIt.quantity : reqIt?.qty;
    const qtyNum = rawQtyVal === undefined ? 1 : Number(rawQtyVal);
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
        `Item ${JSON.stringify(reqIt)} tidak valid. SKU/Kode dan kuantitas (> 0) wajib diisi.`
      );
    }
    return {
      sku,
      qty: qtyNum,
      requestedBoxRaw: String(reqIt?.boxKode || reqIt?.boxId || defaultRequestedBox || '').trim()
    };
  });

  const pendingCableAlerts: Array<{ produkId: number; stokMinus: boolean; deficitMeters: number }> = [];

  const result = await withTicketLock(`CONSUME::${cleanTicketId.toUpperCase()}`, async () => {
    try {
      return await runTransaction(async (conn) => {
        // 1. Check ticket_consumptions idempotency inside transaction with FOR UPDATE
        const existingConsumption = await findConsumptionIdempotencyInTx(conn, cleanTicketId);
        if (existingConsumption) {
          if (ctx.keyRecord?.id) {
            await conn.query('UPDATE api_keys SET last_used_at = CURRENT_TIMESTAMP WHERE id = ?', [ctx.keyRecord.id]);
          }
          return buildConsumptionReplayPayload(existingConsumption, cleanTicketId);
        }

        // 2. PHASE 1 — Validate & Lock ALL items BEFORE any stock mutation
        const showDemo = await isDemoModeEnabled();
        const plannedOps: PlannedConsumeOp[] = [];
        const usedSnIds = new Set<string>();
        const usedBoxQty = new Map<string, number>();

        for (const itemSpec of normalizedItems) {
          const { sku, qty, requestedBoxRaw } = itemSpec;
          const targetBox = requestedBoxRaw ? await resolveActiveBoxInTx(conn, requestedBoxRaw) : null;

          // 2a. Check physical item Serial Number (kode_id)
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
            const rollStatusUpper = String(itemRow.roll_status || '').trim().toUpperCase();
            if (
              normalizeModeStok(itemRow.mode_stok) === 'roll_meter' ||
              rollStatusUpper === 'UTUH' ||
              rollStatusUpper === 'TERBUKA' ||
              rollStatusUpper === 'HABIS'
            ) {
              throw new TicketApiError(
                400,
                'VALIDATION_ERROR',
                `Kode "${sku}" adalah ID roll kabel individual. Untuk pemakaian kabel roll_meter, kirimkan SKU produk kabel dan jumlah meter.`
              );
            }
            if (qty !== 1) {
              throw new TicketApiError(
                400,
                'SERIAL_QUANTITY_INVALID',
                `SKU "${sku}" adalah Serial Number unit tunggal. Kuantitas wajib bernilai 1.`
              );
            }
            if (itemRow.status !== 'aktif' || itemRow.kondisi === 'Rusak' || usedSnIds.has(itemRow.id)) {
              throw new TicketApiError(
                409,
                'OUT_OF_STOCK',
                `Item "${sku}" tidak tersedia (${itemRow.status} / ${itemRow.kondisi || 'Baik'}).`
              );
            }
            if (targetBox && itemRow.box_id !== targetBox.id) {
              throw new TicketApiError(
                409,
                'OUT_OF_STOCK',
                `Item "${sku}" tersimpan di box "${itemRow.kode_box}", bukan di box "${targetBox.kode}".`
              );
            }
            usedSnIds.add(itemRow.id);
            plannedOps.push({ kind: 'SN', sku, item: itemRow });
            continue;
          }

          // 2b. Match product SKU (prefix_id / PROD-<id> / p.nama)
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
          const canonicalProdMode = normalizeModeStok(matchedProduk.mode_stok, matchedProduk.sumber_id);

          if (canonicalProdMode === 'roll_meter') {
            const metersCm = toCm(qty);
            const maxAllowedMeters = Math.max(Number(matchedProduk.roll_length_default || 1000) * 10, 20000);
            if (metersCm <= 0 || qty > maxAllowedMeters) {
              throw new TicketApiError(
                400,
                'VALIDATION_ERROR',
                `Panjang meter (${qty} m) untuk "${prodName}" harus > 0 dan maksimal ${maxAllowedMeters} m.`
              );
            }
            const existingCableOp = plannedOps.find(
              (op): op is Extract<PlannedConsumeOp, { kind: 'ROLL_METER' }> =>
                op.kind === 'ROLL_METER' && op.produk.id === matchedProduk.id
            );
            if (existingCableOp) {
              existingCableOp.meters = fromCm(toCm(existingCableOp.meters) + metersCm);
            } else {
              plannedOps.push({
                kind: 'ROLL_METER',
                sku,
                meters: fromCm(metersCm),
                produk: matchedProduk
              });
            }
            continue;
          }

          // Auto Generate SN (`otomatis`): allow SKU + qty consumption by auto-picking active non-Rusak items FIFO
          if (canonicalProdMode === 'per_id' && String(matchedProduk.sumber_id || '').toLowerCase() === 'otomatis') {
            if (!Number.isInteger(qty)) {
              throw new TicketApiError(
                400,
                'VALIDATION_ERROR',
                `SKU "${sku}" menggunakan mode unit Auto Generate SN dan kuantitas wajib bilangan bulat (> 0).`
              );
            }
            const autoItemSql = targetBox
              ? `SELECT i.*, b.kode AS kode_box, p.nama AS nama_produk, p.mode_stok, p.tipe_stok
                 FROM item i
                 JOIN box b ON i.box_id = b.id
                 JOIN produk p ON i.produk_id = p.id
                 WHERE i.produk_id = ? AND i.status = 'aktif' AND i.box_id = ?
                   AND (i.kondisi IS NULL OR LOWER(TRIM(i.kondisi)) != 'rusak')${demoModeSqlPredicate('i', showDemo)}
                 ORDER BY i.dibuat_pada ASC, i.id ASC
                 FOR UPDATE OF i`
              : `SELECT i.*, b.kode AS kode_box, p.nama AS nama_produk, p.mode_stok, p.tipe_stok
                 FROM item i
                 JOIN box b ON i.box_id = b.id
                 JOIN produk p ON i.produk_id = p.id
                 WHERE i.produk_id = ? AND i.status = 'aktif'
                   AND (i.kondisi IS NULL OR LOWER(TRIM(i.kondisi)) != 'rusak')${demoModeSqlPredicate('i', showDemo)}
                 ORDER BY i.dibuat_pada ASC, i.id ASC
                 FOR UPDATE OF i`;
            const autoItemParams = targetBox ? [matchedProduk.id, targetBox.id] : [matchedProduk.id];
            const activePool = (await conn.query(autoItemSql, autoItemParams)) as LockedSnItemRow[];
            const eligibleItems = (activePool || []).filter(
              (it) =>
                !usedSnIds.has(it.id) &&
                it.status === 'aktif' &&
                String(it.kondisi || '').trim().toLowerCase() !== 'rusak' &&
                (!targetBox || it.box_id === targetBox.id)
            );
            if (eligibleItems.length < qty) {
              throw new TicketApiError(
                409,
                'OUT_OF_STOCK',
                targetBox
                  ? `Stok "${prodName}" di box "${targetBox.kode}" tidak mencukupi! Tersedia: ${eligibleItems.length}, Diminta: ${qty}.`
                  : `Stok "${prodName}" (${sku}) tidak mencukupi! Tersedia: ${eligibleItems.length}, Diminta: ${qty}.`
              );
            }
            const chosenItems = eligibleItems.slice(0, qty);
            for (const ci of chosenItems) {
              usedSnIds.add(ci.id);
            }
            plannedOps.push({
              kind: 'SN_AUTO_FIFO',
              sku,
              produk: matchedProduk,
              items: chosenItems,
              targetBox
            });
            continue;
          }

          // Strict SN Enforcement: scan_sn serial-tracked products MUST provide physical SN (kode_id)
          if (canonicalProdMode !== 'jumlah') {
            throw new TicketApiError(
              400,
              'SERIAL_REQUIRED',
              `Produk "${prodName}" (${sku}) menggunakan pelacakan Serial Number (serial). Kirimkan kode Serial Number fisik (kode_id) dengan kuantitas 1.`
            );
          }

          if (!Number.isInteger(qty)) {
            throw new TicketApiError(
              400,
              'VALIDATION_ERROR',
              `SKU "${sku}" menggunakan mode kuantitas unit dan wajib bernilai bilangan bulat (> 0).`
            );
          }

          // Lock & check stok_jumlah rows
          const sjRows = (await conn.query(
            `SELECT sj.*, b.kode AS box_kode
             FROM stok_jumlah sj
             JOIN box b ON sj.box_id = b.id
             WHERE sj.produk_id = ? AND sj.jumlah > 0${demoModeSqlPredicate('sj', showDemo)}
             FOR UPDATE OF sj`,
            [matchedProduk.id]
          )) as LockedStokJumlahRow[];

          const eligibleBoxRows = (sjRows || []).filter((sj) => {
            if (targetBox && sj.box_id !== targetBox.id) return false;
            const alreadyUsed = usedBoxQty.get(`${matchedProduk.id}::${sj.box_id}`) || 0;
            const avail = Math.max(0, Number(sj.jumlah || 0) - Number(sj.reserved_qty || 0) - alreadyUsed);
            return avail > 0;
          });

          const availPool = eligibleBoxRows.reduce((sum, sj) => {
            const alreadyUsed = usedBoxQty.get(`${matchedProduk.id}::${sj.box_id}`) || 0;
            return sum + Math.max(0, Number(sj.jumlah || 0) - Number(sj.reserved_qty || 0) - alreadyUsed);
          }, 0);

          if (availPool < qty) {
            throw new TicketApiError(
              409,
              'OUT_OF_STOCK',
              targetBox
                ? `Stok "${prodName}" di box "${targetBox.kode}" tidak mencukupi! Tersedia: ${availPool}, Diminta: ${qty}.`
                : `Stok "${prodName}" (${sku}) tidak mencukupi! Tersedia: ${availPool}, Diminta: ${qty}.`
            );
          }

          let remainingToDeduct = qty;
          const boxDeductions: Array<{ box_id: string; box_kode: string; take: number }> = [];
          for (const sj of eligibleBoxRows) {
            if (remainingToDeduct <= 0) break;
            const boxMapKey = `${matchedProduk.id}::${sj.box_id}`;
            const alreadyUsed = usedBoxQty.get(boxMapKey) || 0;
            const availBox = Math.max(0, Number(sj.jumlah || 0) - Number(sj.reserved_qty || 0) - alreadyUsed);
            if (availBox <= 0) continue;
            const take = Math.min(availBox, remainingToDeduct);
            usedBoxQty.set(boxMapKey, alreadyUsed + take);
            boxDeductions.push({
              box_id: sj.box_id,
              box_kode: sj.box_kode || targetBox?.kode || sj.box_id,
              take
            });
            remainingToDeduct -= take;
          }

          if (remainingToDeduct > 0) {
            throw new TicketApiError(
              409,
              'OUT_OF_STOCK',
              `Stok bebas di box untuk "${prodName}" tidak mencukupi.`
            );
          }

          plannedOps.push({
            kind: 'QUANTITY',
            sku,
            qty,
            produk: matchedProduk,
            targetBox,
            boxDeductions
          });
        }

        // 3. PHASE 2 — Execute all validated stock mutations & activity logs atomically
        const processed: Array<{
          sku: string;
          name: string;
          deductedQty: number;
          remainingQty: number;
          unit: string;
          boxKode?: string | null;
          itemCodes?: string[];
          status: string;
        }> = [];
        const lowStockAlerts: string[] = [];
        const activityIds: string[] = [];

        const actorId = ctx.actorUser?.id || 'api-system';
        const recordedByNama =
          ctx.source === 'SIMULATOR'
            ? `${ctx.actorUser?.name || 'Admin'} (Simulator)`
            : cleanSystemName || ctx.keyRecord?.name || 'Sistem Tiket';

        for (const op of plannedOps) {
          if (op.kind === 'ROLL_METER') {
            const cableRes = await CableStockService.consumeCable(
              {
                produkId: op.produk.id,
                meters: op.meters,
                userId: actorId,
                actorId,
                actorName: cleanTechnician,
                recordedById: actorId,
                recordedByName: recordedByNama,
                recordedByRole: ctx.actorUser ? undefined : 'developer',
                source: 'TICKET',
                externalRef: cleanTicketId,
                recipientDestination: `${cleanTechnician} (${cleanSystemName})`,
                catatan: `${cleanSystemName}: ${cleanTicketTitle} (${op.meters} m)`,
                skipWaAlert: true
              },
              { conn, _skipLock: true }
            );

            if (cableRes.id_aktivitas) activityIds.push(cableRes.id_aktivitas);
            pendingCableAlerts.push({
              produkId: op.produk.id,
              stokMinus: cableRes.stok_minus,
              deficitMeters: cableRes.deficit_meters
            });

            const rollBoxCodes = Array.from(
              new Set(cableRes.deductions.map((d) => d.box_kode).filter(Boolean) as string[])
            ).join(', ') || null;
            const prodLabel = op.produk.nama || op.produk.produk_nama || op.sku;

            processed.push({
              sku: op.sku,
              name: prodLabel,
              deductedQty: cableRes.requested_meters,
              remainingQty: cableRes.summary_after.total_meter,
              unit: 'meter',
              boxKode: rollBoxCodes,
              itemCodes: cableRes.deductions.map((d) => d.kode_id),
              status: cableRes.stok_minus
                ? 'STOK_MINUS'
                : cableRes.summary_after.total_meter <= 0
                  ? 'OUT_OF_STOCK'
                  : 'NORMAL'
            });

            if (cableRes.stok_minus) {
              lowStockAlerts.push(`${prodLabel} (Stok Minus ${cableRes.deficit_meters} m)`);
            } else if (cableRes.summary_after.total_meter <= 0) {
              lowStockAlerts.push(`${prodLabel} (Habis)`);
            }
          } else if (op.kind === 'SN') {
            await conn.query("UPDATE item SET status = 'keluar' WHERE id = ?", [op.item.id]);
            const remaining = await getStockInTx(conn, op.item.produk_id);
            const itemName = op.item.nama_produk || op.item.produk_nama || op.item.kode_id;

            const act = await ActivityLogService.recordActivity(
              {
                aksi: 'barang_keluar',
                pelaku_id: actorId,
                actor_id: actorId,
                actor_nama: cleanTechnician,
                recorded_by_id: actorId,
                recorded_by_nama: recordedByNama,
                tipe_mutasi: 'KELUAR',
                reference_type: 'EXTERNAL_TICKET',
                reference_number: cleanTicketId,
                recipient_destination: `${cleanTechnician} (${cleanSystemName})`,
                box_asal: op.item.kode_box,
                qty_total: 1,
                is_demo: Number(op.item.is_demo || 0) === 1 ? 1 : 0,
                catatan: `${cleanSystemName}: ${cleanTicketTitle}`,
                details: [
                  {
                    produk_id: op.item.produk_id,
                    item_id: op.item.id,
                    kode_id: op.item.kode_id,
                    nama_snapshot: itemName,
                    jumlah: 1,
                    status_sebelum: 'aktif',
                    status_sesudah: 'keluar'
                  }
                ]
              },
              conn
            );

            if (act?.idAktivitas) activityIds.push(act.idAktivitas);

            processed.push({
              sku: op.item.kode_id,
              name: itemName,
              deductedQty: 1,
              remainingQty: remaining,
              unit: op.item.tipe_stok || 'unit',
              boxKode: op.item.kode_box || null,
              itemCodes: [op.item.kode_id],
              status: remaining === 0 ? 'OUT_OF_STOCK' : remaining <= 3 ? 'LOW_STOCK' : 'NORMAL'
            });
            if (remaining <= 3) lowStockAlerts.push(itemName);
          } else if (op.kind === 'SN_AUTO_FIFO') {
            const boxCodesSet = new Set<string>();
            const pickedCodes: string[] = [];
            const detailEntries: ActivityDetailInput[] = [];
            const prodLabel = op.produk.nama || op.produk.produk_nama || op.sku;

            for (const it of op.items) {
              await conn.query("UPDATE item SET status = 'keluar' WHERE id = ?", [it.id]);
              if (it.kode_box) boxCodesSet.add(it.kode_box);
              pickedCodes.push(it.kode_id);
              detailEntries.push({
                produk_id: op.produk.id,
                item_id: it.id,
                kode_id: it.kode_id,
                nama_snapshot: prodLabel,
                jumlah: 1,
                status_sebelum: 'aktif',
                status_sesudah: 'keluar'
              });
            }

            const remaining = await getStockInTx(conn, op.produk.id);
            const boxSummary = op.targetBox?.kode || Array.from(boxCodesSet).join(', ') || null;

            const act = await ActivityLogService.recordActivity(
              {
                aksi: 'barang_keluar',
                pelaku_id: actorId,
                actor_id: actorId,
                actor_nama: cleanTechnician,
                recorded_by_id: actorId,
                recorded_by_nama: recordedByNama,
                tipe_mutasi: 'KELUAR',
                reference_type: 'EXTERNAL_TICKET',
                reference_number: cleanTicketId,
                recipient_destination: `${cleanTechnician} (${cleanSystemName})`,
                box_asal: boxSummary || undefined,
                qty_total: op.items.length,
                is_demo: Number(op.produk.is_demo || 0) === 1 ? 1 : 0,
                catatan: `${cleanSystemName}: ${cleanTicketTitle} (Auto FIFO: ${pickedCodes.join(', ')})`,
                details: detailEntries
              },
              conn
            );

            if (act?.idAktivitas) activityIds.push(act.idAktivitas);

            processed.push({
              sku: op.sku,
              name: prodLabel,
              deductedQty: op.items.length,
              remainingQty: remaining,
              unit: op.produk.tipe_stok || 'unit',
              boxKode: boxSummary,
              itemCodes: pickedCodes,
              status: remaining === 0 ? 'OUT_OF_STOCK' : remaining <= 3 ? 'LOW_STOCK' : 'NORMAL'
            });
            if (remaining <= 3) lowStockAlerts.push(prodLabel);
          } else {
            const usedBoxes = new Set<string>();
            for (const bd of op.boxDeductions) {
              await conn.query(
                'UPDATE stok_jumlah SET jumlah = jumlah - ? WHERE produk_id = ? AND box_id = ?',
                [bd.take, op.produk.id, bd.box_id]
              );
              usedBoxes.add(bd.box_kode);
            }

            const nextStock = await getStockInTx(conn, op.produk.id);
            const boxSummary = op.targetBox?.kode || Array.from(usedBoxes).join(', ') || null;
            const prodName = op.produk.nama || op.produk.produk_nama || op.sku;

            const act = await ActivityLogService.recordActivity(
              {
                aksi: 'barang_keluar',
                pelaku_id: actorId,
                actor_id: actorId,
                actor_nama: cleanTechnician,
                recorded_by_id: actorId,
                recorded_by_nama: recordedByNama,
                tipe_mutasi: 'KELUAR',
                reference_type: 'EXTERNAL_TICKET',
                reference_number: cleanTicketId,
                recipient_destination: `${cleanTechnician} (${cleanSystemName})`,
                box_asal: boxSummary || undefined,
                qty_total: op.qty,
                is_demo: Number(op.produk.is_demo || 0) === 1 ? 1 : 0,
                catatan: `${cleanSystemName}: ${cleanTicketTitle}`,
                details: [
                  {
                    produk_id: op.produk.id,
                    item_id: null,
                    kode_id: op.produk.prefix_id || `PROD-${op.produk.id}`,
                    nama_snapshot: prodName,
                    jumlah: op.qty,
                    status_sebelum: 'aktif',
                    status_sesudah: 'keluar'
                  }
                ]
              },
              conn
            );

            if (act?.idAktivitas) activityIds.push(act.idAktivitas);

            processed.push({
              sku: op.sku,
              name: prodName,
              deductedQty: op.qty,
              remainingQty: nextStock,
              unit: op.produk.tipe_stok || 'unit',
              boxKode: boxSummary,
              status: nextStock === 0 ? 'OUT_OF_STOCK' : nextStock <= 3 ? 'LOW_STOCK' : 'NORMAL'
            });

            if (nextStock <= 3) {
              lowStockAlerts.push(prodName);
            }
          }
        }

        if (ctx.keyRecord?.id) {
          await conn.query('UPDATE api_keys SET last_used_at = CURRENT_TIMESTAMP WHERE id = ?', [ctx.keyRecord.id]);
        }

        const resultPayload = {
          ok: true,
          duplicate: false,
          message: `Pemotongan stok otomatis untuk tiket "${cleanTicketId}" berhasil diproses.`,
          ticketId: cleanTicketId,
          ticketTitle: cleanTicketTitle,
          systemName: cleanSystemName,
          technicianName: cleanTechnician,
          source: ctx.source,
          activityIds,
          processedItems: processed,
          lowStockAlerts
        };

        const activeDemoFlag = showDemo ? 1 : 0;
        await conn.query(
          `INSERT INTO ticket_consumptions (ticket_id, source, system_name, technician_name, activity_ids_json, response_json, is_demo)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            cleanTicketId,
            ctx.source,
            cleanSystemName,
            cleanTechnician,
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
    } catch (err: unknown) {
      if (isDuplicateEntryError(err)) {
        const showDemo = await isDemoModeEnabled();
        const rows = await executeQuery<TicketConsumptionRow>(
          `SELECT * FROM ticket_consumptions WHERE UPPER(ticket_id) = UPPER(?)${demoModeSqlPredicate(undefined, showDemo)} LIMIT 1`,
          [cleanTicketId]
        );
        if (rows?.[0]) {
          if (ctx.keyRecord?.id) {
            await executeQuery('UPDATE api_keys SET last_used_at = CURRENT_TIMESTAMP WHERE id = ?', [ctx.keyRecord.id]);
          }
          return buildConsumptionReplayPayload(rows[0], cleanTicketId);
        }
      }
      throw err;
    }
  });

  if (!result._idempotentReplay && pendingCableAlerts.length > 0) {
    for (const al of pendingCableAlerts) {
      WhatsappAlertService.evaluateAndNotifyCable(al.produkId, {
        stokMinus: al.stokMinus,
        deficitMeters: al.deficitMeters,
        triggerSource: `Integrasi Tiket (${cleanTicketId})`
      }).catch(() => {});
    }
  }

  return result;
}

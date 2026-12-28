/**
 * Catalog Product Create & Edit Modals (Mode Stok & Aturan ID)
 * Extracted from CatalogV2Manager.tsx (Tahap 5.5)
 */

import React from 'react';
import { Lock, QrCode, RefreshCw, Ruler } from 'lucide-react';
import type { Jenis, Produk } from '../../services/catalogApi';
import type { SNPattern } from '../../utils/snPatternUtils';
import { AlertBanner } from '../common/AlertBanner';
import { Button } from '../common/Button';
import { Input, PasswordInput, Select, Textarea } from '../common/FormControls';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../common/Modal';
import { Radio } from '../common/Radio';

export interface CatalogBoxOption {
  id: string;
  kode: string;
  keterangan?: string | null;
}

export interface AddProductModalProps {
  isOpen: boolean;
  onClose: () => void;
  canManageSnPatterns: boolean;
  jenisList: Jenis[];
  boxesList: CatalogBoxOption[];
  activeSnPatterns: SNPattern[];
  snPatternsLoading: boolean;
  snPatternsError: string | null;
  loadSnPatterns: () => void | Promise<void>;
  findActivePatternByRegex: (regexStr: string) => SNPattern | undefined;
  onOpenSnPatternsTab: () => void;
  newProdJenisId: number | '';
  handleJenisSelectionInCreate: (jenisIdVal: number) => void;
  newProdNama: string;
  setNewProdNama: React.Dispatch<React.SetStateAction<string>>;
  newProdKategori: 'fast_moving' | 'recycle';
  setNewProdKategori: React.Dispatch<React.SetStateAction<'fast_moving' | 'recycle'>>;
  newProdKategoriBarang: 'Alat' | 'Barang Habis Pakai';
  setNewProdKategoriBarang: React.Dispatch<React.SetStateAction<'Alat' | 'Barang Habis Pakai'>>;
  newProdTipeStok: string;
  setNewProdTipeStok: React.Dispatch<React.SetStateAction<string>>;
  newProdSumberId: 'scan_sn' | 'otomatis';
  setNewProdSumberId: React.Dispatch<React.SetStateAction<'scan_sn' | 'otomatis'>>;
  newProdModeStok: 'per_id' | 'jumlah' | 'roll_meter';
  setNewProdModeStok: React.Dispatch<React.SetStateAction<'per_id' | 'jumlah' | 'roll_meter'>>;
  newProdRollLen: string;
  setNewProdRollLen: React.Dispatch<React.SetStateAction<string>>;
  newProdPrefixId: string;
  setNewProdPrefixId: React.Dispatch<React.SetStateAction<string>>;
  newProdPolaId: string;
  setNewProdPolaId: React.Dispatch<React.SetStateAction<string>>;
  newProdPolaIdError: string | null;
  setNewProdPolaIdError: React.Dispatch<React.SetStateAction<string | null>>;
  newProdTestSn: string;
  setNewProdTestSn: React.Dispatch<React.SetStateAction<string>>;
  newProdCatatan: string;
  setNewProdCatatan: React.Dispatch<React.SetStateAction<string>>;
  newProdStokAwal: string;
  setNewProdStokAwal: React.Dispatch<React.SetStateAction<string>>;
  newProdBoxId: string;
  setNewProdBoxId: React.Dispatch<React.SetStateAction<string>>;
  tipeStokSuggestions: string[];
  newProdPolaRef: React.RefObject<HTMLInputElement | null>;
  newProdScanPatternRef: React.RefObject<HTMLSelectElement | null>;
  handleCreateProduct: (e: React.FormEvent<HTMLFormElement>) => void | Promise<void>;
}

export const AddProductModal: React.FC<AddProductModalProps> = ({
  isOpen,
  onClose,
  canManageSnPatterns,
  jenisList,
  boxesList,
  activeSnPatterns,
  snPatternsLoading,
  snPatternsError,
  loadSnPatterns,
  findActivePatternByRegex,
  onOpenSnPatternsTab,
  newProdJenisId,
  handleJenisSelectionInCreate,
  newProdNama,
  setNewProdNama,
  newProdKategori,
  setNewProdKategori,
  newProdKategoriBarang,
  setNewProdKategoriBarang,
  newProdTipeStok,
  setNewProdTipeStok,
  newProdSumberId,
  setNewProdSumberId,
  newProdModeStok,
  setNewProdModeStok,
  newProdRollLen,
  setNewProdRollLen,
  newProdPrefixId,
  setNewProdPrefixId,
  newProdPolaId,
  setNewProdPolaId,
  newProdPolaIdError,
  setNewProdPolaIdError,
  newProdTestSn,
  setNewProdTestSn,
  newProdCatatan,
  setNewProdCatatan,
  newProdStokAwal,
  setNewProdStokAwal,
  newProdBoxId,
  setNewProdBoxId,
  tipeStokSuggestions,
  newProdPolaRef,
  newProdScanPatternRef,
  handleCreateProduct,
}) => {
  const isAddProductOpen = isOpen;
  const setIsAddProductOpen = (open: boolean) => { if (!open) onClose(); };
  const setManageSubTab = (tab: 'catalog' | 'sn-patterns') => {
    if (tab === 'sn-patterns') onOpenSnPatternsTab();
  };

  return (
      <Modal
        isOpen={isAddProductOpen}
        onClose={() => setIsAddProductOpen(false)}
        size="md"
        closeOnBackdrop={false}
        closeOnEsc={false}
        labelledBy="create-product-modal-title"
      >
        <ModalHeader onClose={() => setIsAddProductOpen(false)}>
          <h3 id="create-product-modal-title" className="font-semibold text-fg text-base">
            Buat Produk Baru
          </h3>
        </ModalHeader>

        <form onSubmit={handleCreateProduct} className="flex flex-col flex-1 min-h-0 text-xs">
          <ModalBody className="space-y-4">
              <div>
                <label className="block font-semibold text-fg-label mb-1">
                  Pilih Kategori Katalog *
                </label>
                <Select
                  required
                  value={newProdJenisId}
                  onChange={(e) => handleJenisSelectionInCreate(Number(e.target.value))}
                >
                  {jenisList.map((j) => (
                    <option key={j.id} value={j.id}>
                      {j.nama}
                    </option>
                  ))}
                </Select>
              </div>

              <div>
                <label className="block font-semibold text-fg-label mb-1">
                  Nama Produk * (Contoh: Adaptor 12V 2A, ONT ZTE F609, Kabel UTP Cat6)
                </label>
                <Input
                  type="text"
                  required
                  placeholder="Contoh: ONT ZTE F609 V3"
                  value={newProdNama}
                  onChange={(e) => setNewProdNama(e.target.value)}
                />
              </div>

              <div>
                <label className="block font-semibold text-fg-label mb-1">
                  Kategori Perputaran *
                </label>
                <div className="flex flex-wrap items-center gap-4">
                  <Radio
                    size="sm"
                    name="newProdKategori"
                    checked={newProdKategori === 'fast_moving'}
                    onChange={() => setNewProdKategori('fast_moving')}
                    label="Fast Moving (Pengadaan Baru)"
                    labelClassName="text-fg-label"
                  />
                  <Radio
                    size="sm"
                    name="newProdKategori"
                    checked={newProdKategori === 'recycle'}
                    onChange={() => setNewProdKategori('recycle')}
                    label="Recycle (Bekas Tarikan / Servis)"
                    labelClassName="text-fg-label"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-fg-label mb-1">
                    Jenis Barang *
                  </label>
                  <Select
                    value={newProdKategoriBarang}
                    onChange={(e) => setNewProdKategoriBarang(e.target.value as 'Alat' | 'Barang Habis Pakai')}
                    className="font-semibold"
                  >
                    <option value="Barang Habis Pakai">Barang Habis Pakai</option>
                    <option value="Alat">Alat (Toolkit / Equipment)</option>
                  </Select>
                </div>

                <div>
                  <label className="block font-semibold text-fg-label mb-1">
                    Satuan Stok *
                  </label>
                  <Input
                    type="text"
                    required
                    disabled={newProdModeStok === 'roll_meter'}
                    value={newProdModeStok === 'roll_meter' ? 'roll' : newProdTipeStok}
                    onChange={(e) => setNewProdTipeStok(e.target.value)}
                    mono
                  />
                  {newProdModeStok !== 'roll_meter' && (
                    <div className="flex flex-wrap items-center gap-1 mt-1.5">
                      {tipeStokSuggestions.map((sug) => (
                        <button
                          type="button"
                          key={sug}
                          onClick={() => setNewProdTipeStok(sug)}
                          className={`text-xs px-1.5 py-0.5 rounded transition-colors ${
                            newProdTipeStok.toLowerCase() === sug.toLowerCase()
                              ? 'bg-accent-solid text-on-solid font-semibold'
                              : 'bg-inset text-fg-sub hover:bg-hover'
                          }`}
                        >
                          {sug}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Mode Stok & Aturan ID */}
              <div className="p-3.5 ui-surface-modal-sub rounded-[var(--radius-inner)] border border-line-subtle space-y-3">
                <div>
                  <span className="font-semibold text-fg-label block mb-1.5">
                    Mode Pelacakan Stok:
                  </span>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setNewProdModeStok('per_id')}
                      className={`p-2 rounded-lg border text-left transition-colors ${
                        newProdModeStok !== 'roll_meter'
                          ? 'border-accent bg-accent-soft text-accent-text font-semibold'
                          : 'border-line bg-surface-nested text-fg-sub hover:bg-hover'
                      }`}
                    >
                      <span className="block text-xs">Standar (Unit Ber-SN)</span>
                      <span className="block text-xs font-normal text-fg-muted">
                        Scan SN pabrik atau Auto Generate SN dari template
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setNewProdModeStok('roll_meter');
                        setNewProdSumberId('otomatis');
                      }}
                      className={`p-2 rounded-lg border text-left transition-colors ${
                        newProdModeStok === 'roll_meter'
                          ? 'border-accent bg-accent-soft text-accent-text font-semibold'
                          : 'border-line bg-surface-nested text-fg-sub hover:bg-hover'
                      }`}
                    >
                      <span className="flex items-center gap-1 text-xs">
                        <Ruler className="w-3.5 h-3.5" />
                        <span>Roll (meter) · Kabel</span>
                      </span>
                      <span className="block text-xs font-normal text-fg-muted">
                        Lacak per roll (UTUH/TERBUKA/HABIS) &amp; sisa meter
                      </span>
                    </button>
                  </div>
                </div>

                {newProdModeStok === 'roll_meter' && (
                  <div>
                    <label className="block font-semibold text-fg-label mb-1">
                      Panjang per Roll Standar (meter) *
                    </label>
                    <Input
                      type="number"
                      step="0.01"
                      min="0.01"
                      required
                      value={newProdRollLen}
                      onChange={(e) => setNewProdRollLen(e.target.value)}
                      mono
                      className="tabular-nums font-semibold"
                    />
                  </div>
                )}

                {newProdModeStok !== 'roll_meter' && (
                  <div>
                    <span className="font-semibold text-fg-label block mb-1.5">
                      Metode Identitas Fisik Item (ID Rule):
                    </span>
                    <div className="grid grid-cols-2 gap-2">
                      {(['scan_sn', 'otomatis'] as const).map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => {
                            setNewProdSumberId(mode);
                            if (!findActivePatternByRegex(newProdPolaId)) {
                              setNewProdPolaId('');
                              setNewProdTestSn('');
                            }
                            setNewProdPolaIdError(null);
                          }}
                          className={`p-2 rounded-lg border text-left flex flex-col justify-between transition-colors ${
                            newProdSumberId === mode
                              ? 'border-accent bg-accent-soft text-accent-text font-semibold'
                              : 'border-line bg-surface-nested text-fg-sub hover:bg-hover'
                          }`}
                        >
                          <span className="text-xs font-semibold">
                            {mode === 'scan_sn' ? 'Scan SN' : 'Auto Generate SN'}
                          </span>
                          <span className="text-xs font-normal text-fg-muted mt-0.5">
                            {mode === 'scan_sn'
                              ? 'Scan barcode / SN fisik pabrik'
                              : 'Buat SN otomatis dari template SN Patterns'}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {newProdSumberId === 'otomatis' && (
                  <div>
                    <label className="block font-medium text-fg-sub mb-1">
                      SKU / Prefix Produk (Opsional — untuk integrasi API)
                    </label>
                    <Input
                      type="text"
                      placeholder={newProdModeStok === 'roll_meter' ? 'Contoh: CAT6' : 'Contoh: ADP12-'}
                      value={newProdPrefixId}
                      onChange={(e) => setNewProdPrefixId(e.target.value)}
                      mono
                    />
                  </div>
                )}

                {newProdModeStok !== 'roll_meter' && (() => {
                  const selectedPat = findActivePatternByRegex(newProdPolaId);
                  return (
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label
                          htmlFor="new-prod-scan-sn-pattern"
                          className="block font-medium text-fg-sub"
                        >
                          Template SN Patterns (Wajib) *
                        </label>
                        {canManageSnPatterns && (
                          <button
                            type="button"
                            onClick={() => {
                              setIsAddProductOpen(false);
                              setManageSubTab('sn-patterns');
                            }}
                            className="inline-flex items-center gap-1 text-xs font-semibold text-accent-text hover:underline cursor-pointer"
                          >
                            <QrCode className="w-3.5 h-3.5" />
                            <span>Kelola di SN Patterns</span>
                          </button>
                        )}
                      </div>

                      {snPatternsError && (
                        <AlertBanner
                          variant="danger"
                          action={
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              leftIcon={<RefreshCw className="w-3 h-3" />}
                              onClick={() => void loadSnPatterns()}
                            >
                              Muat Ulang Pola
                            </Button>
                          }
                        >
                          {snPatternsError}
                        </AlertBanner>
                      )}

                      <Select
                        id="new-prod-scan-sn-pattern"
                        ref={newProdScanPatternRef}
                        required
                        invalid={Boolean(newProdPolaIdError)}
                        disabled={snPatternsLoading}
                        value={newProdPolaId}
                        onChange={(e) => {
                          setNewProdPolaId(e.target.value);
                          setNewProdTestSn('');
                          if (newProdPolaIdError) setNewProdPolaIdError(null);
                        }}
                      >
                        <option value="">
                          {snPatternsLoading
                            ? 'Memuat daftar pola SN...'
                            : activeSnPatterns.length === 0
                            ? 'Belum ada pola SN aktif di SN Patterns'
                            : '-- Pilih pola SN dari daftar --'}
                        </option>
                        {activeSnPatterns.map((pat) => (
                          <option key={pat.id} value={pat.pola_regex.trim()}>
                            {pat.nama} — {pat.pola_sederhana || pat.pola_regex}
                          </option>
                        ))}
                      </Select>

                      {!snPatternsLoading && !snPatternsError && activeSnPatterns.length === 0 && (
                        <AlertBanner variant="warning">
                          Belum ada pola SN aktif. Buat atau aktifkan pola di menu{' '}
                          <strong>Catalog → Manage &amp; Settings → SN Patterns</strong> terlebih dahulu.
                        </AlertBanner>
                      )}

                      {newProdPolaIdError && (
                        <p className="text-xs text-danger font-medium">{newProdPolaIdError}</p>
                      )}

                      {selectedPat && (
                        <div className="p-2.5 rounded-xl bg-inset border border-line-subtle space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <span className="text-fg-muted">
                              Contoh SN:{' '}
                              <code className="font-mono font-semibold text-fg">
                                {selectedPat.contoh_sn}
                              </code>
                            </span>
                            <code className="font-mono text-fg-sub">
                              {selectedPat.pola_regex}
                            </code>
                          </div>
                          <div className="flex items-center gap-2">
                            <Input
                              size="sm"
                              type="text"
                              placeholder="Tempel contoh SN untuk menguji pola"
                              value={newProdTestSn}
                              onChange={(e) => setNewProdTestSn(e.target.value)}
                              mono
                              className="!w-auto flex-1 min-w-0 !text-xs"
                            />
                            {newProdTestSn.trim() && (() => {
                              try {
                                const ok = new RegExp(selectedPat.pola_regex.trim(), 'i').test(
                                  newProdTestSn.trim()
                                );
                                return (
                                  <span
                                    className={`text-xs font-semibold shrink-0 ${
                                      ok ? 'text-success' : 'text-danger'
                                    }`}
                                  >
                                    {ok ? 'Cocok' : 'Tidak cocok'}
                                  </span>
                                );
                              } catch {
                                return (
                                  <span className="text-xs font-semibold text-danger">
                                    Format pola tidak valid
                                  </span>
                                );
                              }
                            })()}
                          </div>
                          <p className="text-xs text-fg-muted">
                            Salinan pola ini akan disimpan ke produk saat dibuat sehingga tetap aman jika daftar pola berubah.
                          </p>
                        </div>
                      )}
                    </div>
                  );
                })()}

                {newProdModeStok === 'roll_meter' && (
                  <div className="space-y-1.5">
                    <label className="block font-medium text-fg-sub">
                      Pola Validasi ID Roll (Opsional)
                    </label>
                    <Input
                      ref={newProdPolaRef}
                      type="text"
                      invalid={Boolean(newProdPolaIdError)}
                      placeholder="Contoh: ^CAT6-[0-9]{4}$"
                      value={newProdPolaId}
                      onChange={(e) => {
                        setNewProdPolaId(e.target.value);
                        if (newProdPolaIdError) setNewProdPolaIdError(null);
                      }}
                      mono
                    />
                    {newProdPolaIdError && (
                      <p className="text-xs text-danger font-medium">{newProdPolaIdError}</p>
                    )}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-fg-label mb-1">
                    Stok Awal Fisik (Opsional)
                  </label>
                  <div className="relative">
                    <Input
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      value={newProdStokAwal}
                      onFocus={(e) => e.target.select()}
                      onChange={(e) => setNewProdStokAwal(e.target.value.replace(/\D/g, ''))}
                      onBlur={() => { if (!newProdStokAwal) setNewProdStokAwal('0'); }}
                      mono
                      className="font-semibold pr-12"
                    />
                    <span className="absolute right-3 top-1/2 -translate-y-1/2 text-fg-muted text-xs">
                      {newProdModeStok === 'roll_meter' ? 'roll' : newProdTipeStok || 'unit'}
                    </span>
                  </div>
                </div>

                <div>
                  <label className="block font-semibold text-fg-label mb-1">
                    Box Tujuan Stok Awal
                  </label>
                  <Select
                    value={newProdBoxId}
                    onChange={(e) => setNewProdBoxId(e.target.value)}
                  >
                    <option value="">-- Otomatis / Gudang Utama --</option>
                    {boxesList.map((b: any) => (
                      <option key={b.id} value={b.id}>
                        {b.kode} {b.keterangan ? `(${b.keterangan})` : ''}
                      </option>
                    ))}
                  </Select>
                </div>
              </div>

              <div>
                <label className="block font-semibold text-fg-label mb-1">
                  Catatan / Keterangan Tambahan
                </label>
                <Textarea
                  radius="inset"
                  rows={2}
                  placeholder="Keterangan data barang atau peruntukan..."
                  value={newProdCatatan}
                  onChange={(e) => setNewProdCatatan(e.target.value)}
                />
              </div>

          </ModalBody>

          <ModalFooter>
            <Button
              variant="secondary"
              size="md"
              onClick={() => setIsAddProductOpen(false)}
              className="!font-normal"
            >
              Batal
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="md"
              className="!font-semibold"
            >
              Simpan Produk
            </Button>
          </ModalFooter>
        </form>
      </Modal>
  );
};

export interface EditProductModalProps {
  editingProductTarget: Produk | null;
  onClose: () => void;
  canManageSnPatterns: boolean;
  activeSnPatterns: SNPattern[];
  snPatternsLoading: boolean;
  snPatternsError: string | null;
  loadSnPatterns: () => void | Promise<void>;
  findActivePatternByRegex: (regexStr: string) => SNPattern | undefined;
  onOpenSnPatternsTab: () => void;
  editProdNama: string;
  setEditProdNama: React.Dispatch<React.SetStateAction<string>>;
  editProdKategori: 'fast_moving' | 'recycle';
  setEditProdKategori: React.Dispatch<React.SetStateAction<'fast_moving' | 'recycle'>>;
  editProdKategoriBarang: 'Alat' | 'Barang Habis Pakai';
  setEditProdKategoriBarang: React.Dispatch<React.SetStateAction<'Alat' | 'Barang Habis Pakai'>>;
  editProdTipeStok: string;
  setEditProdTipeStok: React.Dispatch<React.SetStateAction<string>>;
  editProdCatatan: string;
  setEditProdCatatan: React.Dispatch<React.SetStateAction<string>>;
  editProdSumberId: 'scan_sn' | 'otomatis';
  setEditProdSumberId: React.Dispatch<React.SetStateAction<'scan_sn' | 'otomatis'>>;
  editProdModeStok: 'per_id' | 'jumlah' | 'roll_meter';
  setEditProdModeStok: React.Dispatch<React.SetStateAction<'per_id' | 'jumlah' | 'roll_meter'>>;
  editProdRollLen: string;
  setEditProdRollLen: React.Dispatch<React.SetStateAction<string>>;
  editProdPrefixId: string;
  setEditProdPrefixId: React.Dispatch<React.SetStateAction<string>>;
  editProdPolaId: string;
  setEditProdPolaId: React.Dispatch<React.SetStateAction<string>>;
  editProdPolaIdError: string | null;
  setEditProdPolaIdError: React.Dispatch<React.SetStateAction<string | null>>;
  editProdTestSn: string;
  setEditProdTestSn: React.Dispatch<React.SetStateAction<string>>;
  editProdAlasan: string;
  setEditProdAlasan: React.Dispatch<React.SetStateAction<string>>;
  editProdConfirmTyped: string;
  setEditProdConfirmTyped: React.Dispatch<React.SetStateAction<string>>;
  editProdReauthPassword: string;
  setEditProdReauthPassword: React.Dispatch<React.SetStateAction<string>>;
  editProdNeedsReauth: boolean;
  savingProductEdit: boolean;
  editProdPolaRef: React.RefObject<HTMLInputElement | null>;
  editProdScanPatternRef: React.RefObject<HTMLSelectElement | null>;
  editProdConfirmRef: React.RefObject<HTMLInputElement | null>;
  editProdReauthRef: React.RefObject<HTMLInputElement | null>;
  handleSaveProductAndIdRule: (e: React.FormEvent<HTMLFormElement>) => void | Promise<void>;
}

export const EditProductModal: React.FC<EditProductModalProps> = ({
  editingProductTarget,
  onClose,
  canManageSnPatterns,
  activeSnPatterns,
  snPatternsLoading,
  snPatternsError,
  loadSnPatterns,
  findActivePatternByRegex,
  onOpenSnPatternsTab,
  editProdNama,
  setEditProdNama,
  editProdKategori,
  setEditProdKategori,
  editProdKategoriBarang,
  setEditProdKategoriBarang,
  editProdTipeStok,
  setEditProdTipeStok,
  editProdCatatan,
  setEditProdCatatan,
  editProdSumberId,
  setEditProdSumberId,
  editProdModeStok,
  setEditProdModeStok,
  editProdRollLen,
  setEditProdRollLen,
  editProdPrefixId,
  setEditProdPrefixId,
  editProdPolaId,
  setEditProdPolaId,
  editProdPolaIdError,
  setEditProdPolaIdError,
  editProdTestSn,
  setEditProdTestSn,
  editProdAlasan,
  setEditProdAlasan,
  editProdConfirmTyped,
  setEditProdConfirmTyped,
  editProdReauthPassword,
  setEditProdReauthPassword,
  editProdNeedsReauth,
  savingProductEdit,
  editProdPolaRef,
  editProdScanPatternRef,
  editProdConfirmRef,
  editProdReauthRef,
  handleSaveProductAndIdRule,
}) => {
  if (!editingProductTarget) return null;
  const setEditingProductTarget = (val: Produk | null) => { if (!val) onClose(); };
  const setManageSubTab = (tab: 'catalog' | 'sn-patterns') => {
    if (tab === 'sn-patterns') onOpenSnPatternsTab();
  };

  return (
    <>
      {editingProductTarget && (
        <Modal
          isOpen={Boolean(editingProductTarget)}
          onClose={() => setEditingProductTarget(null)}
          size="md"
          className="!max-w-lg"
          closeOnBackdrop={false}
          closeOnEsc={false}
          labelledBy="edit-product-modal-title"
        >
          <ModalHeader onClose={() => setEditingProductTarget(null)}>
            <h3 id="edit-product-modal-title" className="font-semibold text-fg text-base">
              Ubah Produk &amp; Aturan ID
            </h3>
            <span className="text-xs text-fg-muted">
              Produk saat ini: <strong>{editingProductTarget.nama}</strong>
            </span>
          </ModalHeader>

          <form onSubmit={handleSaveProductAndIdRule} className="flex flex-col flex-1 min-h-0 text-xs">
            <ModalBody className="space-y-3.5">
              {Boolean(editingProductTarget.id_dikunci) && (
                <AlertBanner
                  variant="warning"
                  icon={<Lock className="w-4 h-4 shrink-0" />}
                >
                  Aturan ID produk ini sudah <strong>dikunci</strong> karena stok fisik pernah tercatat. Perubahan aturan ID memerlukan alasan dan ketik ulang nama produk.
                </AlertBanner>
              )}

              <div>
                <label className="block font-semibold text-fg-label mb-1">
                  Nama Produk *
                </label>
                <Input
                  type="text"
                  required
                  value={editProdNama}
                  onChange={(e) => setEditProdNama(e.target.value)}
                  className="font-semibold"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div>
                  <label className="block font-semibold text-fg-label mb-1">
                    Perputaran
                  </label>
                  <Select
                    value={editProdKategori}
                    onChange={(e) => setEditProdKategori(e.target.value as 'fast_moving' | 'recycle')}
                  >
                    <option value="fast_moving">Fast Moving</option>
                    <option value="recycle">Recycle</option>
                  </Select>
                </div>

                <div>
                  <label className="block font-semibold text-fg-label mb-1">
                    Jenis Barang
                  </label>
                  <Select
                    value={editProdKategoriBarang}
                    onChange={(e) => setEditProdKategoriBarang(e.target.value as 'Alat' | 'Barang Habis Pakai')}
                  >
                    <option value="Barang Habis Pakai">Habis Pakai</option>
                    <option value="Alat">Alat</option>
                  </Select>
                </div>

                <div>
                  <label className="block font-semibold text-fg-label mb-1">
                    Satuan Stok
                  </label>
                  <Input
                    type="text"
                    required
                    value={editProdTipeStok}
                    onChange={(e) => setEditProdTipeStok(e.target.value)}
                    mono
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold text-fg-label mb-1">
                  Mode Stok Produk
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={Boolean(editingProductTarget.id_dikunci) && editingProductTarget.mode_stok === 'roll_meter'}
                    onClick={() => setEditProdModeStok('per_id')}
                    className={`py-1.5 px-2.5 rounded-[var(--radius-inner)] border text-left text-xs disabled:opacity-40 transition-colors ${
                      editProdModeStok !== 'roll_meter'
                        ? 'border-accent bg-accent-soft text-accent-text font-semibold'
                        : 'ui-surface-modal-sub text-fg-sub hover:bg-hover'
                    }`}
                  >
                    Standar (Unit Ber-SN)
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(editingProductTarget.id_dikunci) && editingProductTarget.mode_stok !== 'roll_meter'}
                    onClick={() => {
                      setEditProdModeStok('roll_meter');
                      setEditProdSumberId('otomatis');
                    }}
                    className={`py-1.5 px-2.5 rounded-[var(--radius-inner)] border text-left text-xs flex items-center gap-1 disabled:opacity-40 transition-colors ${
                      editProdModeStok === 'roll_meter'
                        ? 'border-accent bg-accent-soft text-accent-text font-semibold'
                        : 'ui-surface-modal-sub text-fg-sub hover:bg-hover'
                    }`}
                  >
                    <Ruler className="w-3.5 h-3.5 shrink-0" />
                    <span>Roll (meter)</span>
                  </button>
                </div>
              </div>

              {editProdModeStok === 'roll_meter' && (
                <div>
                  <label className="block font-semibold text-fg-label mb-1">
                    Panjang per Roll Standar (meter) *
                  </label>
                  <Input
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    value={editProdRollLen}
                    onChange={(e) => setEditProdRollLen(e.target.value)}
                    mono
                    className="tabular-nums font-semibold"
                  />
                </div>
              )}

              {editProdModeStok !== 'roll_meter' && (
                <div>
                  <label className="block font-semibold text-fg-label mb-1">
                    Metode Identitas SN
                  </label>
                  <Select
                    value={editProdSumberId}
                    onChange={(e) => {
                      const next = e.target.value as 'scan_sn' | 'otomatis';
                      setEditProdSumberId(next);
                      if (!findActivePatternByRegex(editProdPolaId)) {
                        const fallbackMatch = findActivePatternByRegex(editingProductTarget?.pola_id || '');
                        setEditProdPolaId(fallbackMatch ? fallbackMatch.pola_regex.trim() : '');
                        setEditProdTestSn('');
                      }
                      setEditProdPolaIdError(null);
                    }}
                  >
                    <option value="scan_sn">Scan SN (Barcode / SN Fisik Pabrik)</option>
                    <option value="otomatis">Auto Generate SN (Template SN Patterns)</option>
                  </Select>
                </div>
              )}

              {editProdSumberId === 'otomatis' && (
                <div>
                  <label className="block font-semibold text-fg-label mb-1">
                    SKU / Prefix Produk (Opsional)
                  </label>
                  <Input
                    type="text"
                    placeholder="Contoh: ADP12-"
                    value={editProdPrefixId}
                    onChange={(e) => setEditProdPrefixId(e.target.value)}
                    mono
                  />
                </div>
              )}

              {editProdModeStok !== 'roll_meter' && (() => {
                const selectedPat = findActivePatternByRegex(editProdPolaId);
                const legacyRawPola = (editingProductTarget?.pola_id || '').trim();
                const needsMigration = !findActivePatternByRegex(legacyRawPola);
                const isTemplateChanged =
                  editProdSumberId === 'otomatis' &&
                  editProdPolaId.trim().length > 0 &&
                  editProdPolaId.trim() !== legacyRawPola;
                const activeWarehouseCount = Number(
                  editingProductTarget?.stok_tersedia ?? editingProductTarget?.total_stok ?? 0
                );
                return (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label
                        htmlFor="edit-prod-scan-sn-pattern"
                        className="block font-semibold text-fg-label"
                      >
                        Template SN Patterns (Wajib) *
                      </label>
                      {canManageSnPatterns && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingProductTarget(null);
                            setManageSubTab('sn-patterns');
                          }}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-accent-text hover:underline cursor-pointer"
                        >
                          <QrCode className="w-3.5 h-3.5" />
                          <span>Kelola di SN Patterns</span>
                        </button>
                      )}
                    </div>

                    {needsMigration && !selectedPat && (
                      <AlertBanner variant="warning" role="status">
                        Pola lama{legacyRawPola ? ` (${legacyRawPola})` : ''} belum terdaftar atau sedang nonaktif di SN Patterns. Pilih salah satu template aktif di bawah untuk melanjutkan.
                      </AlertBanner>
                    )}

                    {isTemplateChanged && activeWarehouseCount > 0 && (
                      <AlertBanner variant="warning" role="status">
                        <strong>{activeWarehouseCount} unit aktif</strong> di gudang akan otomatis mendapatkan SN baru sesuai template ini saat disimpan (unit yang sudah keluar atau diarsip tidak berubah).
                      </AlertBanner>
                    )}

                    {snPatternsError && (
                      <AlertBanner
                        variant="danger"
                        action={
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            leftIcon={<RefreshCw className="w-3 h-3" />}
                            onClick={() => void loadSnPatterns()}
                          >
                            Muat Ulang Pola
                          </Button>
                        }
                      >
                        {snPatternsError}
                      </AlertBanner>
                    )}

                    <Select
                      id="edit-prod-scan-sn-pattern"
                      ref={editProdScanPatternRef}
                      required
                      invalid={Boolean(editProdPolaIdError)}
                      disabled={snPatternsLoading}
                      value={editProdPolaId}
                      onChange={(e) => {
                        setEditProdPolaId(e.target.value);
                        setEditProdTestSn('');
                        if (editProdPolaIdError) setEditProdPolaIdError(null);
                      }}
                    >
                      <option value="">
                        {snPatternsLoading
                          ? 'Memuat daftar pola SN...'
                          : activeSnPatterns.length === 0
                          ? 'Belum ada pola SN aktif di SN Patterns'
                          : '-- Pilih pola SN dari daftar --'}
                      </option>
                      {activeSnPatterns.map((pat) => (
                        <option key={pat.id} value={pat.pola_regex.trim()}>
                          {pat.nama} — {pat.pola_sederhana || pat.pola_regex}
                        </option>
                      ))}
                    </Select>

                    {editProdPolaIdError && (
                      <p className="text-xs text-danger font-medium">{editProdPolaIdError}</p>
                    )}

                    {selectedPat && (
                      <div className="p-2.5 rounded-xl bg-inset border border-line-subtle space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="text-fg-muted">
                            Contoh SN:{' '}
                            <code className="font-mono font-semibold text-fg">
                              {selectedPat.contoh_sn}
                            </code>
                          </span>
                          <code className="font-mono text-fg-sub">
                            {selectedPat.pola_regex}
                          </code>
                        </div>
                        <div className="flex items-center gap-2">
                          <Input
                            size="sm"
                            type="text"
                            placeholder="Tempel contoh SN untuk menguji pola"
                            value={editProdTestSn}
                            onChange={(e) => setEditProdTestSn(e.target.value)}
                            mono
                            className="!w-auto flex-1 min-w-0 !text-xs"
                          />
                          {editProdTestSn.trim() && (() => {
                            try {
                              const ok = new RegExp(selectedPat.pola_regex.trim(), 'i').test(
                                editProdTestSn.trim()
                              );
                              return (
                                <span
                                  className={`text-xs font-semibold shrink-0 ${
                                    ok ? 'text-success' : 'text-danger'
                                  }`}
                                >
                                  {ok ? 'Cocok' : 'Tidak cocok'}
                                </span>
                              );
                            } catch {
                              return (
                                <span className="text-xs font-semibold text-danger">
                                  Format pola tidak valid
                                </span>
                              );
                            }
                          })()}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })()}

              {editProdModeStok === 'roll_meter' && (
                <div className="space-y-1.5">
                  <label className="block font-semibold text-fg-label">
                    Pola Validasi ID Roll (Opsional)
                  </label>
                  <Input
                    ref={editProdPolaRef}
                    type="text"
                    invalid={Boolean(editProdPolaIdError)}
                    placeholder="Contoh: ^CAT6-[0-9]{4}$"
                    value={editProdPolaId}
                    onChange={(e) => {
                      setEditProdPolaId(e.target.value);
                      if (editProdPolaIdError) setEditProdPolaIdError(null);
                    }}
                    mono
                  />
                  {editProdPolaIdError && (
                    <p className="text-xs text-danger font-medium">{editProdPolaIdError}</p>
                  )}
                </div>
              )}

              <div>
                <label className="block font-semibold text-fg-label mb-1">
                  Catatan Produk
                </label>
                <Textarea
                  radius="inset"
                  rows={2}
                  value={editProdCatatan}
                  onChange={(e) => setEditProdCatatan(e.target.value)}
                />
              </div>

              {Boolean(editingProductTarget.id_dikunci) &&
                (editProdSumberId !== editingProductTarget.sumber_id ||
                  editProdModeStok !== editingProductTarget.mode_stok ||
                  (editProdPrefixId.trim() || '') !== (editingProductTarget.prefix_id || '') ||
                  editProdPolaId.trim() !== (editingProductTarget.pola_id || '') ||
                  (editProdModeStok === 'roll_meter' &&
                    Number(editProdRollLen) !== Number(editingProductTarget.roll_length_default || 0))) && (
                  <div className="p-3 ui-surface-modal-sub border rounded-[var(--radius-inner)] space-y-2.5">
                    <div>
                      <label className="block font-semibold text-fg-label mb-1">
                        Alasan Perubahan Aturan ID *
                      </label>
                      <Input
                        size="sm"
                        type="text"
                        required
                        value={editProdAlasan}
                        onChange={(e) => setEditProdAlasan(e.target.value)}
                        placeholder="Jelaskan alasan perubahan aturan ID..."
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-fg-label mb-1">
                        Ketik ulang nama produk persis <code className="font-mono text-warning">{editingProductTarget.nama}</code> *
                      </label>
                      <Input
                        ref={editProdConfirmRef}
                        size="sm"
                        type="text"
                        required
                        placeholder={editingProductTarget.nama}
                        value={editProdConfirmTyped}
                        onChange={(e) => setEditProdConfirmTyped(e.target.value)}
                        mono
                      />
                    </div>
                    {editProdNeedsReauth && (
                      <div>
                        <label className="block font-semibold text-danger mb-1">
                          Verifikasi Kata Sandi Akun Anda *
                        </label>
                        <PasswordInput
                          ref={editProdReauthRef}
                          size="sm"
                          required
                          placeholder="Masukkan kata sandi Anda"
                          value={editProdReauthPassword}
                          onChange={(e) => setEditProdReauthPassword(e.target.value)}
                          className="!border-danger-line"
                        />
                      </div>
                    )}
                  </div>
                )}
            </ModalBody>

            <ModalFooter>
              <Button
                variant="secondary"
                size="md"
                onClick={() => setEditingProductTarget(null)}
                className="!font-normal"
              >
                Batal
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="md"
                loading={savingProductEdit}
                className="!font-semibold"
              >
                {savingProductEdit ? 'Menyimpan...' : 'Simpan Perubahan'}
              </Button>
            </ModalFooter>
          </form>
        </Modal>
      )}
    </>
  );
};

/**
 * Catalog Category CRUD, Move Product & Delete Choice Modals
 * Extracted from CatalogV2Manager.tsx (Tahap 5.5)
 */

import React from 'react';
import { AlertTriangle, ArrowRightLeft, Pencil } from 'lucide-react';
import type { Jenis, Produk } from '../../services/catalogApi';
import { Button } from '../common/Button';
import { Input, Select } from '../common/FormControls';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../common/Modal';
import { Radio } from '../common/Radio';

export interface AddCategoryModalProps {
  isOpen: boolean;
  onClose: () => void;
  newJenisNama: string;
  setNewJenisNama: React.Dispatch<React.SetStateAction<string>>;
  newJenisSumberId: 'scan_sn' | 'otomatis';
  setNewJenisSumberId: React.Dispatch<React.SetStateAction<'scan_sn' | 'otomatis'>>;
  newJenisPrefix: string;
  setNewJenisPrefix: React.Dispatch<React.SetStateAction<string>>;
  handleCreateJenis: (e: React.FormEvent<HTMLFormElement>) => void | Promise<void>;
}

export const AddCategoryModal: React.FC<AddCategoryModalProps> = ({
  isOpen,
  onClose,
  newJenisNama,
  setNewJenisNama,
  newJenisSumberId,
  setNewJenisSumberId,
  newJenisPrefix,
  setNewJenisPrefix,
  handleCreateJenis,
}) => {
  if (!isOpen) return null;
  const isAddJenisOpen = isOpen;
  const setIsAddJenisOpen = (open: boolean) => { if (!open) onClose(); };

  return (
    <>
      {isAddJenisOpen && (
        <Modal
          isOpen={isAddJenisOpen}
          onClose={() => setIsAddJenisOpen(false)}
          size="sm"
          closeOnBackdrop={false}
          closeOnEsc={false}
          labelledBy="add-jenis-modal-title"
        >
          <ModalHeader onClose={() => setIsAddJenisOpen(false)}>
            <h3 id="add-jenis-modal-title" className="font-semibold text-fg text-base">
              Tambah Kategori Baru
            </h3>
          </ModalHeader>

          <form onSubmit={handleCreateJenis} className="flex flex-col flex-1 min-h-0 text-xs">
            <ModalBody className="space-y-3.5">
              <div>
                <label className="block font-semibold text-fg-label mb-1">
                  Nama Kategori * (Contoh: Adaptor, Modem/ONU, Router, SFP, Kabel)
                </label>
                <Input
                  type="text"
                  required
                  placeholder="Contoh: Adaptor"
                  value={newJenisNama}
                  onChange={(e) => setNewJenisNama(e.target.value)}
                />
              </div>

              <div>
                <label className="block font-semibold text-fg-label mb-1">
                  Sumber ID Bawaan untuk Kategori Ini
                </label>
                <Select
                  value={newJenisSumberId}
                  onChange={(e) => setNewJenisSumberId(e.target.value as 'scan_sn' | 'otomatis')}
                >
                  <option value="scan_sn">Scan SN (Barcode / SN Fisik Pabrik)</option>
                  <option value="otomatis">Auto Generate SN (Template SN Patterns)</option>
                </Select>
              </div>

              <div>
                <label className="block font-semibold text-fg-label mb-1">
                  Prefix Bawaan (Opsional)
                </label>
                <Input
                  type="text"
                  placeholder="Contoh: ADP"
                  value={newJenisPrefix}
                  onChange={(e) => setNewJenisPrefix(e.target.value)}
                  mono
                />
              </div>
            </ModalBody>

            <ModalFooter>
              <Button
                variant="secondary"
                size="md"
                onClick={() => setIsAddJenisOpen(false)}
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
                Simpan Kategori
              </Button>
            </ModalFooter>
          </form>
        </Modal>
      )}
    </>
  );
};

export interface EditCategoryModalProps {
  editingJenis: Jenis | null;
  onClose: () => void;
  editJenisNama: string;
  setEditJenisNama: React.Dispatch<React.SetStateAction<string>>;
  editJenisSumberId: 'scan_sn' | 'otomatis';
  setEditJenisSumberId: React.Dispatch<React.SetStateAction<'scan_sn' | 'otomatis'>>;
  editJenisPrefix: string;
  setEditJenisPrefix: React.Dispatch<React.SetStateAction<string>>;
  savingJenis: boolean;
  handleUpdateJenis: (e: React.FormEvent<HTMLFormElement>) => void | Promise<void>;
}

export const EditCategoryModal: React.FC<EditCategoryModalProps> = ({
  editingJenis,
  onClose,
  editJenisNama,
  setEditJenisNama,
  editJenisSumberId,
  setEditJenisSumberId,
  editJenisPrefix,
  setEditJenisPrefix,
  savingJenis,
  handleUpdateJenis,
}) => {
  if (!editingJenis) return null;
  const setEditingJenis = (val: Jenis | null) => { if (!val) onClose(); };

  return (
    <>
      {editingJenis && (
        <Modal
          isOpen={Boolean(editingJenis)}
          onClose={() => setEditingJenis(null)}
          size="sm"
          closeOnBackdrop={false}
          closeOnEsc={false}
          labelledBy="edit-jenis-modal-title"
        >
          <ModalHeader onClose={() => setEditingJenis(null)}>
            <h3 id="edit-jenis-modal-title" className="font-semibold text-fg text-base flex items-center gap-2">
              <Pencil className="w-4 h-4 text-fg-muted" />
              <span>Ubah Kategori</span>
            </h3>
          </ModalHeader>

          <form onSubmit={handleUpdateJenis} className="flex flex-col flex-1 min-h-0 text-xs">
            <ModalBody className="space-y-3.5">
              <div>
                <label className="block font-semibold text-fg-label mb-1">
                  Nama Kategori *
                </label>
                <Input
                  type="text"
                  required
                  value={editJenisNama}
                  onChange={(e) => setEditJenisNama(e.target.value)}
                />
              </div>

              <div>
                <label className="block font-semibold text-fg-label mb-1">
                  Sumber ID Bawaan
                </label>
                <Select
                  value={editJenisSumberId}
                  onChange={(e) => setEditJenisSumberId(e.target.value as 'scan_sn' | 'otomatis')}
                >
                  <option value="scan_sn">Scan SN (Barcode / SN Fisik Pabrik)</option>
                  <option value="otomatis">Auto Generate SN (Template SN Patterns)</option>
                </Select>
              </div>

              <div>
                <label className="block font-semibold text-fg-label mb-1">
                  Prefix Bawaan (Opsional)
                </label>
                <Input
                  type="text"
                  value={editJenisPrefix}
                  onChange={(e) => setEditJenisPrefix(e.target.value)}
                  placeholder="Contoh: ADP"
                  mono
                />
              </div>
            </ModalBody>

            <ModalFooter>
              <Button
                variant="secondary"
                size="md"
                onClick={() => setEditingJenis(null)}
                className="!font-normal"
              >
                Batal
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="md"
                loading={savingJenis}
                className="!font-semibold"
              >
                {savingJenis ? 'Menyimpan...' : 'Simpan Perubahan'}
              </Button>
            </ModalFooter>
          </form>
        </Modal>
      )}

    </>
  );
};

export interface MoveProductModalProps {
  movingProductTarget: Produk | null;
  onClose: () => void;
  jenisList: Jenis[];
  moveProdTargetJenisId: string;
  setMoveProdTargetJenisId: React.Dispatch<React.SetStateAction<string>>;
  movingProdSubmitting: boolean;
  handleExecuteMoveSingleProduct: (e: React.FormEvent<HTMLFormElement>) => void | Promise<void>;
}

export const MoveProductModal: React.FC<MoveProductModalProps> = ({
  movingProductTarget,
  onClose,
  jenisList,
  moveProdTargetJenisId,
  setMoveProdTargetJenisId,
  movingProdSubmitting,
  handleExecuteMoveSingleProduct,
}) => {
  if (!movingProductTarget) return null;
  const setMovingProductTarget = (val: Produk | null) => { if (!val) onClose(); };

  return (
    <>
      {movingProductTarget && (
        <Modal
          isOpen={Boolean(movingProductTarget)}
          onClose={() => setMovingProductTarget(null)}
          size="sm"
          closeOnBackdrop={false}
          closeOnEsc={false}
          labelledBy="move-product-modal-title"
        >
          <ModalHeader onClose={() => setMovingProductTarget(null)}>
            <h3 id="move-product-modal-title" className="font-semibold text-fg text-base flex items-center gap-2">
              <ArrowRightLeft className="w-4 h-4 text-fg-muted" />
              <span>Pindah Produk ke Kategori Lain</span>
            </h3>
            <span className="text-xs text-fg-muted">
              Produk: <strong>{movingProductTarget.nama}</strong> ({movingProductTarget.jenis_nama})
            </span>
          </ModalHeader>

          <form onSubmit={handleExecuteMoveSingleProduct} className="flex flex-col flex-1 min-h-0 text-xs">
            <ModalBody className="space-y-3.5">
              <div>
                <label className="block font-semibold text-fg-label mb-1">
                  Kategori Tujuan *
                </label>
                <Select
                  required
                  value={moveProdTargetJenisId}
                  onChange={(e) => setMoveProdTargetJenisId(e.target.value)}
                >
                  <option value="">-- Pilih Kategori Tujuan --</option>
                  {jenisList
                    .filter((j) => j.id !== movingProductTarget.jenis_id)
                    .map((j) => (
                      <option key={j.id} value={j.id}>
                        {j.nama} ({j.total_produk || 0} produk)
                      </option>
                    ))}
                </Select>
              </div>
            </ModalBody>

            <ModalFooter>
              <Button
                variant="secondary"
                size="md"
                onClick={() => setMovingProductTarget(null)}
                className="!font-normal"
              >
                Batal
              </Button>
              <Button
                type="submit"
                variant="primary"
                size="md"
                loading={movingProdSubmitting}
                className="!font-semibold"
              >
                {movingProdSubmitting ? 'Memindahkan...' : 'Pindahkan Produk'}
              </Button>
            </ModalFooter>
          </form>
        </Modal>
      )}

    </>
  );
};

export interface CategoryDeleteChoiceState {
  category: Jenis;
  activeProducts: Produk[];
}

export interface CategoryDeleteChoiceModalProps {
  categoryDeleteChoice: CategoryDeleteChoiceState | null;
  onClose: () => void;
  jenisList: Jenis[];
  catDeleteMode: 'move_products' | 'cascade';
  setCatDeleteMode: React.Dispatch<React.SetStateAction<'move_products' | 'cascade'>>;
  catDeleteMoveTargetId: string;
  setCatDeleteMoveTargetId: React.Dispatch<React.SetStateAction<string>>;
  handleConfirmCategoryDeleteChoice: (e: React.FormEvent) => void;
}

export const CategoryDeleteChoiceModal: React.FC<CategoryDeleteChoiceModalProps> = ({
  categoryDeleteChoice,
  onClose,
  jenisList,
  catDeleteMode,
  setCatDeleteMode,
  catDeleteMoveTargetId,
  setCatDeleteMoveTargetId,
  handleConfirmCategoryDeleteChoice,
}) => {
  if (!categoryDeleteChoice) return null;
  const setCategoryDeleteChoice = (val: CategoryDeleteChoiceState | null) => { if (!val) onClose(); };

  return (
    <>
      {categoryDeleteChoice && (
        <Modal
          isOpen={Boolean(categoryDeleteChoice)}
          onClose={() => setCategoryDeleteChoice(null)}
          size="md"
          className="!max-w-lg"
          closeOnBackdrop={false}
          closeOnEsc={false}
          labelledBy="cat-delete-choice-modal-title"
        >
          <ModalHeader onClose={() => setCategoryDeleteChoice(null)}>
            <h3 id="cat-delete-choice-modal-title" className="font-semibold text-fg text-base flex items-center gap-2">
              <AlertTriangle className="w-5 h-5 text-warning" />
              <span>Hapus Kategori &ldquo;{categoryDeleteChoice.category.nama}&rdquo;</span>
            </h3>
            <span className="text-xs text-fg-muted">
              Masih terdapat {categoryDeleteChoice.activeProducts.length} produk aktif di kategori ini.
            </span>
          </ModalHeader>

          <form onSubmit={handleConfirmCategoryDeleteChoice} className="flex flex-col flex-1 min-h-0 text-xs">
            <ModalBody className="space-y-3.5">
              <div className="space-y-2">
                {jenisList.some((j) => j.id !== categoryDeleteChoice.category.id) && (
                  <div
                    className={`p-3 rounded-[var(--radius-inner)] border transition-colors space-y-2 ${
                      catDeleteMode === 'move_products'
                        ? 'border-accent bg-accent-soft'
                        : 'ui-surface-modal-sub'
                    }`}
                  >
                    <Radio
                      size="sm"
                      name="catDeleteMode"
                      checked={catDeleteMode === 'move_products'}
                      onChange={() => setCatDeleteMode('move_products')}
                      label="Pindahkan semua produk ke kategori lain, lalu hapus kategori ini"
                      description="Aman meskipun produk memiliki stok aktif atau riwayat mutasi."
                      labelClassName="font-semibold text-fg"
                      wrapperClassName="w-full"
                    />
                    {catDeleteMode === 'move_products' && (
                      <div className="pl-5.5">
                        <Select
                          size="sm"
                          value={catDeleteMoveTargetId}
                          onChange={(e) => setCatDeleteMoveTargetId(e.target.value)}
                        >
                          {jenisList
                            .filter((j) => j.id !== categoryDeleteChoice.category.id)
                            .map((j) => (
                              <option key={j.id} value={j.id}>
                                {j.nama}
                              </option>
                            ))}
                        </Select>
                      </div>
                    )}
                  </div>
                )}

                <div
                  className={`p-3 rounded-[var(--radius-inner)] border transition-colors ${
                    catDeleteMode === 'cascade'
                      ? 'border-danger bg-danger-soft'
                      : 'ui-surface-modal-sub'
                  }`}
                >
                  <Radio
                    size="sm"
                    tone="danger"
                    name="catDeleteMode"
                    checked={catDeleteMode === 'cascade'}
                    onChange={() => setCatDeleteMode('cascade')}
                    label="Hapus kategori beserta seluruh produknya (Cascade)"
                    description="Hanya diizinkan jika seluruh produk di dalamnya sudah ber-stok 0 (tidak ada stok aktif/dipesan/rusak)."
                    labelClassName="font-semibold text-danger"
                    wrapperClassName="w-full"
                  />
                </div>
              </div>
            </ModalBody>

            <ModalFooter>
              <Button
                variant="secondary"
                size="md"
                onClick={() => setCategoryDeleteChoice(null)}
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
                Lanjutkan Konfirmasi
              </Button>
            </ModalFooter>
          </form>
        </Modal>
      )}
    </>
  );
};

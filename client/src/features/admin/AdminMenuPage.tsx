import { useCallback, useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  Edit3,
  FolderPlus,
  ImagePlus,
  Plus,
  Search,
  Trash2,
  Upload,
  UtensilsCrossed,
} from 'lucide-react';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { EmptyState, SkeletonBlock } from '../../components/ui/Feedback';
import { Modal } from '../../components/ui/Modal';
import { useToast } from '../../components/ui/Toast';
import { apiRequest, ApiRequestError, resolveApiUrl } from '../../lib/api';
import { formatINR } from '../../lib/format';

interface MenuCategory {
  id: string;
  name: string;
  description: string | null;
  sortOrder: number;
  isVisible: boolean;
  _count?: { items: number };
}

interface KitchenStation {
  id: string;
  name: string;
  isActive: boolean;
}

interface MenuImageAsset {
  filename: string;
  imageUrl: string;
}

interface MenuItemRecord {
  id: string;
  categoryId: string;
  stationId: string | null;
  name: string;
  description: string;
  price: number;
  imageUrl: string | null;
  isAvailable: boolean;
  prepTimeMin: number;
  dietaryTags: string[];
  allergens: string[];
  category: { id: string; name: string };
  station: { id: string; name: string } | null;
}

interface DishFormState {
  name: string;
  categoryId: string;
  stationId: string;
  price: string;
  prepTimeMin: string;
  description: string;
  imageUrl: string;
  isAvailable: boolean;
  dietaryTagsText: string;
  allergensText: string;
}

const EMPTY_FORM: DishFormState = {
  name: '',
  categoryId: '',
  stationId: '',
  price: '0',
  prepTimeMin: '15',
  description: '',
  imageUrl: '',
  isAvailable: true,
  dietaryTagsText: '',
  allergensText: '',
};

export function AdminMenuPage() {
  const { notify } = useToast();
  const [items, setItems] = useState<MenuItemRecord[]>([]);
  const [categories, setCategories] = useState<MenuCategory[]>([]);
  const [stations, setStations] = useState<KitchenStation[]>([]);
  const [images, setImages] = useState<MenuImageAsset[]>([]);
  const [loading, setLoading] = useState(true);

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategoryFilter, setSelectedCategoryFilter] = useState<string>('ALL');

  // Food Add/Edit Modal State
  const [dishModalOpen, setDishModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<MenuItemRecord | null>(null);
  const [form, setForm] = useState<DishFormState>(EMPTY_FORM);
  const [localPreviewUrl, setLocalPreviewUrl] = useState<string | null>(null);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [savingDish, setSavingDish] = useState(false);

  // Delete Confirmation Modal
  const [deletingItem, setDeletingItem] = useState<MenuItemRecord | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);

  // Category Modal
  const [catModalOpen, setCatModalOpen] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [newCatDesc, setNewCatDesc] = useState('');
  const [savingCat, setSavingCat] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [itemsData, catsData, stationsData, imgsData] = await Promise.all([
        apiRequest<MenuItemRecord[]>('/api/v1/admin/menu/items', { auth: true }),
        apiRequest<MenuCategory[]>('/api/v1/admin/menu/categories', { auth: true }),
        apiRequest<KitchenStation[]>('/api/v1/admin/menu/stations', { auth: true }),
        apiRequest<MenuImageAsset[]>('/api/v1/admin/menu/images', { auth: true }),
      ]);
      setItems(itemsData);
      setCategories(catsData);
      setStations(stationsData);
      setImages(imgsData);
    } catch (err) {
      notify({
        type: 'error',
        title: 'Failed to load menu data',
        description: err instanceof ApiRequestError ? err.message : undefined,
      });
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    return () => {
      if (localPreviewUrl) {
        URL.revokeObjectURL(localPreviewUrl);
      }
    };
  }, [localPreviewUrl]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      const matchesCat =
        selectedCategoryFilter === 'ALL' || item.categoryId === selectedCategoryFilter;
      const matchesQuery =
        q === '' ||
        item.name.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q);
      return matchesCat && matchesQuery;
    });
  }, [items, searchQuery, selectedCategoryFilter]);

  const openCreateModal = () => {
    setEditingItem(null);
    setLocalPreviewUrl(null);
    setForm({
      ...EMPTY_FORM,
      categoryId: categories[0]?.id ?? '',
      stationId: stations[0]?.id ?? '',
    });
    setDishModalOpen(true);
  };

  const openEditModal = (item: MenuItemRecord) => {
    setEditingItem(item);
    setLocalPreviewUrl(null);
    setForm({
      name: item.name,
      categoryId: item.categoryId,
      stationId: item.stationId ?? '',
      price: String(item.price),
      prepTimeMin: String(item.prepTimeMin),
      description: item.description,
      imageUrl: item.imageUrl ?? '',
      isAvailable: item.isAvailable,
      dietaryTagsText: item.dietaryTags.join(', '),
      allergensText: item.allergens.join(', '),
    });
    setDishModalOpen(true);
  };

  const handleFileUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const objectUrl = URL.createObjectURL(file);
    setLocalPreviewUrl(objectUrl);
    setUploadingImage(true);

    try {
      const fd = new FormData();
      fd.append('image', file);
      const uploaded = await apiRequest<{ filename: string; imageUrl: string }>(
        '/api/v1/admin/menu/upload-image',
        {
          method: 'POST',
          body: fd,
          auth: true,
        },
      );
      setForm((prev) => ({ ...prev, imageUrl: uploaded.imageUrl }));
      setImages((prev) => [{ filename: uploaded.filename, imageUrl: uploaded.imageUrl }, ...prev]);
      notify({ type: 'success', title: 'Photo uploaded', description: uploaded.filename });
    } catch (err) {
      setLocalPreviewUrl(null);
      notify({
        type: 'error',
        title: 'Image upload failed',
        description: err instanceof ApiRequestError ? err.message : undefined,
      });
    } finally {
      setUploadingImage(false);
    }
  };

  const handleSaveDish = async (e: FormEvent) => {
    e.preventDefault();
    setSavingDish(true);
    const payload = {
      name: form.name.trim(),
      categoryId: form.categoryId,
      stationId: form.stationId || null,
      price: Number(form.price),
      prepTimeMin: Number(form.prepTimeMin),
      description: form.description.trim(),
      imageUrl: form.imageUrl.trim() || null,
      isAvailable: form.isAvailable,
      dietaryTags: form.dietaryTagsText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
      allergens: form.allergensText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    };

    try {
      if (editingItem) {
        await apiRequest(`/api/v1/admin/menu/items/${editingItem.id}`, {
          method: 'PATCH',
          auth: true,
          body: JSON.stringify(payload),
        });
        notify({ type: 'success', title: 'Food item updated', description: payload.name });
      } else {
        await apiRequest('/api/v1/admin/menu/items', {
          method: 'POST',
          auth: true,
          body: JSON.stringify(payload),
        });
        notify({ type: 'success', title: 'Food item created', description: payload.name });
      }
      setDishModalOpen(false);
      await loadData();
    } catch (err) {
      notify({
        type: 'error',
        title: 'Could not save food item',
        description: err instanceof ApiRequestError ? err.message : undefined,
      });
    } finally {
      setSavingDish(false);
    }
  };

  const handleToggleAvailability = async (item: MenuItemRecord) => {
    try {
      await apiRequest(`/api/v1/admin/menu/items/${item.id}`, {
        method: 'PATCH',
        auth: true,
        body: JSON.stringify({ isAvailable: !item.isAvailable }),
      });
      setItems((prev) =>
        prev.map((row) =>
          row.id === item.id ? { ...row, isAvailable: !item.isAvailable } : row,
        ),
      );
      notify({
        type: 'success',
        title: `${item.name} marked ${!item.isAvailable ? 'Available' : 'Unavailable'}`,
      });
    } catch (err) {
      notify({
        type: 'error',
        title: 'Failed to toggle availability',
        description: err instanceof ApiRequestError ? err.message : undefined,
      });
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingItem) return;
    setDeletingBusy(true);
    try {
      await apiRequest(`/api/v1/admin/menu/items/${deletingItem.id}`, {
        method: 'DELETE',
        auth: true,
      });
      notify({ type: 'success', title: 'Food item deleted', description: deletingItem.name });
      setDeletingItem(null);
      await loadData();
    } catch (err) {
      notify({
        type: 'error',
        title: 'Failed to delete item',
        description: err instanceof ApiRequestError ? err.message : undefined,
      });
    } finally {
      setDeletingBusy(false);
    }
  };

  const handleCreateCategory = async (e: FormEvent) => {
    e.preventDefault();
    setSavingCat(true);
    try {
      await apiRequest('/api/v1/admin/menu/categories', {
        method: 'POST',
        auth: true,
        body: JSON.stringify({
          name: newCatName.trim(),
          description: newCatDesc.trim() || undefined,
          sortOrder: categories.length + 1,
          isVisible: true,
        }),
      });
      notify({ type: 'success', title: 'Category created', description: newCatName.trim() });
      setNewCatName('');
      setNewCatDesc('');
      setCatModalOpen(false);
      await loadData();
    } catch (err) {
      notify({
        type: 'error',
        title: 'Failed to create category',
        description: err instanceof ApiRequestError ? err.message : undefined,
      });
    } finally {
      setSavingCat(false);
    }
  };

  const previewSrc = localPreviewUrl || (form.imageUrl ? resolveApiUrl(form.imageUrl) : null);

  return (
    <div className="space-y-6">
      {/* Toolbar */}
      <div className="flex flex-col gap-4 rounded-2xl border border-champagne bg-cream/70 p-5 shadow-editorial md:flex-row md:items-center md:justify-between">
        <div className="flex flex-1 flex-col gap-3 sm:flex-row sm:items-center">
          <div className="relative flex-1 max-w-sm">
            <Search className="pointer-events-none absolute left-3.5 top-3 h-4 w-4 text-walnut" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search dishes..."
              className="h-10 w-full rounded-xl border border-champagne bg-ivory pl-10 pr-4 text-sm text-espresso placeholder:text-walnut/60"
            />
          </div>

          <select
            aria-label="Filter by category"
            value={selectedCategoryFilter}
            onChange={(e) => setSelectedCategoryFilter(e.target.value)}
            className="h-10 rounded-xl border border-champagne bg-ivory px-3.5 text-sm font-medium text-espresso"
          >
            <option value="ALL">All Categories ({items.length})</option>
            {categories.map((cat) => (
              <option key={cat.id} value={cat.id}>
                {cat.name} ({cat._count?.items ?? 0})
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Button variant="secondary" onClick={() => setCatModalOpen(true)}>
            <FolderPlus className="h-4 w-4" />
            New Category
          </Button>
          <Button onClick={openCreateModal}>
            <Plus className="h-4 w-4" />
            Add Food Item
          </Button>
        </div>
      </div>

      {/* Food Items Grid */}
      {loading ? (
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <SkeletonBlock key={i} className="h-80 w-full rounded-2xl" />
          ))}
        </div>
      ) : filteredItems.length === 0 ? (
        <EmptyState
          icon={<UtensilsCrossed className="h-6 w-6" />}
          title="No food items match your filter"
          description="Add a new dish with a photo preview or clear your search filter."
          action={<Button onClick={openCreateModal}>Add Food Item</Button>}
        />
      ) : (
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {filteredItems.map((item) => (
            <article
              key={item.id}
              className="flex flex-col overflow-hidden rounded-2xl border border-champagne bg-cream/70 shadow-editorial transition-shadow hover:shadow-editorial-lg"
            >
              <div className="relative aspect-[4/3] overflow-hidden bg-champagne/40">
                {item.imageUrl ? (
                  <img
                    src={resolveApiUrl(item.imageUrl)}
                    alt={item.name}
                    className="h-full w-full object-cover"
                    loading="lazy"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-xs text-walnut">
                    No photo
                  </div>
                )}
                <div className="absolute left-3 top-3 flex gap-1.5">
                  <Badge tone="neutral" className="bg-ivory/95">
                    {item.category.name}
                  </Badge>
                </div>
                <div className="absolute right-3 top-3">
                  <Badge tone={item.isAvailable ? 'sage' : 'burgundy'} className="bg-ivory/95">
                    {item.isAvailable ? 'Available' : 'Hidden'}
                  </Badge>
                </div>
              </div>

              <div className="flex flex-1 flex-col p-4">
                <div className="flex items-start justify-between gap-2">
                  <h3 className="font-serif text-lg font-semibold text-espresso">{item.name}</h3>
                  <span className="tabular-nums shrink-0 text-base font-bold text-gold-text">
                    {formatINR(item.price)}
                  </span>
                </div>
                <p className="mt-1 line-clamp-2 min-h-[2.25rem] text-xs text-walnut">
                  {item.description || 'No description set — click Edit to add details or price.'}
                </p>

                <div className="mt-4 flex items-center justify-between gap-2 border-t border-champagne pt-3">
                  <button
                    type="button"
                    onClick={() => void handleToggleAvailability(item)}
                    className="text-xs font-semibold text-walnut underline-offset-2 hover:text-espresso hover:underline"
                  >
                    {item.isAvailable ? 'Mark Unavailable' : 'Mark Available'}
                  </button>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => openEditModal(item)}
                      aria-label={`Edit ${item.name}`}
                      className="rounded-lg border border-champagne bg-ivory p-2 text-espresso transition-colors hover:bg-champagne/60"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeletingItem(item)}
                      aria-label={`Delete ${item.name}`}
                      className="rounded-lg border border-burgundy/30 bg-ivory p-2 text-burgundy transition-colors hover:bg-burgundy/10"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}

      {/* Add / Edit Food Item Modal with Live Image Preview */}
      <Modal
        open={dishModalOpen}
        onClose={() => setDishModalOpen(false)}
        title={editingItem ? `Edit Food Item: ${editingItem.name}` : 'Add New Food Item'}
        subtitle="Upload a food photo or choose from existing restaurant assets with live preview."
        maxWidthClass="max-w-3xl"
      >
        <form onSubmit={handleSaveDish} className="space-y-6">
          <div className="grid gap-6 md:grid-cols-2">
            {/* Left: Live Image Preview + Upload + Existing Asset Picker */}
            <div className="space-y-3">
              <label className="block text-sm font-semibold text-espresso">
                Food Photo Preview
              </label>
              <div className="relative aspect-[4/3] overflow-hidden rounded-2xl border border-champagne bg-cream">
                {previewSrc ? (
                  <img
                    src={previewSrc}
                    alt={form.name || 'Food preview'}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full flex-col items-center justify-center text-walnut">
                    <ImagePlus className="h-8 w-8 text-gold-text" />
                    <span className="mt-2 text-xs">Select or upload a photo to preview</span>
                  </div>
                )}
              </div>

              <div className="flex items-center gap-2">
                <label className="inline-flex flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl border border-espresso bg-espresso px-3.5 py-2.5 text-xs font-semibold text-ivory transition-colors hover:bg-walnut">
                  <Upload className="h-4 w-4" />
                  <span>{uploadingImage ? 'Uploading...' : 'Upload New Photo'}</span>
                  <input
                    type="file"
                    accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
                    onChange={handleFileUpload}
                    className="hidden"
                    disabled={uploadingImage}
                  />
                </label>
              </div>

              <div>
                <p className="mb-1.5 text-xs font-semibold text-walnut">
                  Or pick from stored restaurant photos ({images.length}):
                </p>
                <div className="grid max-h-36 grid-cols-5 gap-1.5 overflow-y-auto rounded-xl border border-champagne bg-cream/60 p-2">
                  {images.map((img) => {
                    const selected = form.imageUrl === img.imageUrl;
                    return (
                      <button
                        key={img.imageUrl}
                        type="button"
                        onClick={() => {
                          setLocalPreviewUrl(null);
                          setForm((prev) => ({ ...prev, imageUrl: img.imageUrl }));
                        }}
                        title={img.filename}
                        className={`relative aspect-square overflow-hidden rounded-lg border-2 transition-all ${
                          selected
                            ? 'border-antique-gold ring-2 ring-antique-gold/40'
                            : 'border-transparent hover:border-walnut/40'
                        }`}
                      >
                        <img
                          src={resolveApiUrl(img.imageUrl)}
                          alt={img.filename}
                          className="h-full w-full object-cover"
                        />
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label htmlFor="dish-image-url" className="block text-xs font-semibold text-walnut">
                  Saved Image Path
                </label>
                <input
                  id="dish-image-url"
                  type="text"
                  value={form.imageUrl}
                  onChange={(e) => {
                    setLocalPreviewUrl(null);
                    setForm((prev) => ({ ...prev, imageUrl: e.target.value }));
                  }}
                  placeholder="/uploads/menu/Burger.jpg"
                  className="mt-1 h-9 w-full rounded-lg border border-champagne bg-ivory px-3 text-xs text-espresso"
                />
              </div>
            </div>

            {/* Right: Food Metadata */}
            <div className="space-y-4">
              <div>
                <label htmlFor="dish-name" className="block text-sm font-semibold text-espresso">
                  Dish Name *
                </label>
                <input
                  id="dish-name"
                  required
                  value={form.name}
                  onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
                  className="mt-1 h-10 w-full rounded-xl border border-champagne bg-ivory px-3.5 text-sm text-espresso"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="dish-price" className="block text-sm font-semibold text-espresso">
                    Price (INR ₹) *
                  </label>
                  <input
                    id="dish-price"
                    type="number"
                    min="0"
                    step="0.01"
                    required
                    value={form.price}
                    onChange={(e) => setForm((prev) => ({ ...prev, price: e.target.value }))}
                    className="tabular-nums mt-1 h-10 w-full rounded-xl border border-champagne bg-ivory px-3.5 text-sm text-espresso"
                  />
                </div>
                <div>
                  <label htmlFor="dish-prep" className="block text-sm font-semibold text-espresso">
                    Prep Time (min)
                  </label>
                  <input
                    id="dish-prep"
                    type="number"
                    min="1"
                    max="180"
                    value={form.prepTimeMin}
                    onChange={(e) => setForm((prev) => ({ ...prev, prepTimeMin: e.target.value }))}
                    className="tabular-nums mt-1 h-10 w-full rounded-xl border border-champagne bg-ivory px-3.5 text-sm text-espresso"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="dish-cat" className="block text-sm font-semibold text-espresso">
                    Category *
                  </label>
                  <select
                    id="dish-cat"
                    required
                    value={form.categoryId}
                    onChange={(e) => setForm((prev) => ({ ...prev, categoryId: e.target.value }))}
                    className="mt-1 h-10 w-full rounded-xl border border-champagne bg-ivory px-3 text-sm text-espresso"
                  >
                    {categories.map((cat) => (
                      <option key={cat.id} value={cat.id}>
                        {cat.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="dish-station" className="block text-sm font-semibold text-espresso">
                    Kitchen Station
                  </label>
                  <select
                    id="dish-station"
                    value={form.stationId}
                    onChange={(e) => setForm((prev) => ({ ...prev, stationId: e.target.value }))}
                    className="mt-1 h-10 w-full rounded-xl border border-champagne bg-ivory px-3 text-sm text-espresso"
                  >
                    <option value="">Unassigned</option>
                    {stations.map((st) => (
                      <option key={st.id} value={st.id}>
                        {st.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label htmlFor="dish-desc" className="block text-sm font-semibold text-espresso">
                  Description
                </label>
                <textarea
                  id="dish-desc"
                  rows={3}
                  value={form.description}
                  onChange={(e) => setForm((prev) => ({ ...prev, description: e.target.value }))}
                  placeholder="Optional culinary notes or ingredients..."
                  className="mt-1 w-full rounded-xl border border-champagne bg-ivory p-3 text-sm text-espresso"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="dish-tags" className="block text-xs font-semibold text-walnut">
                    Dietary Tags (comma separated)
                  </label>
                  <input
                    id="dish-tags"
                    value={form.dietaryTagsText}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, dietaryTagsText: e.target.value }))
                    }
                    placeholder="VEG, SPICY"
                    className="mt-1 h-9 w-full rounded-lg border border-champagne bg-ivory px-3 text-xs text-espresso"
                  />
                </div>
                <div>
                  <label htmlFor="dish-allergens" className="block text-xs font-semibold text-walnut">
                    Allergens (comma separated)
                  </label>
                  <input
                    id="dish-allergens"
                    value={form.allergensText}
                    onChange={(e) => setForm((prev) => ({ ...prev, allergensText: e.target.value }))}
                    placeholder="Dairy, Gluten"
                    className="mt-1 h-9 w-full rounded-lg border border-champagne bg-ivory px-3 text-xs text-espresso"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2.5 pt-1 text-sm font-medium text-espresso">
                <input
                  type="checkbox"
                  checked={form.isAvailable}
                  onChange={(e) => setForm((prev) => ({ ...prev, isAvailable: e.target.checked }))}
                  className="h-4 w-4 accent-espresso"
                />
                Available on Customer QR Menu
              </label>
            </div>
          </div>

          <div className="flex justify-end gap-3 border-t border-champagne pt-4">
            <Button type="button" variant="secondary" onClick={() => setDishModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" isLoading={savingDish}>
              {editingItem ? 'Save Changes' : 'Create Food Item'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Delete Confirmation Modal */}
      <Modal
        open={Boolean(deletingItem)}
        onClose={() => setDeletingItem(null)}
        title="Delete Food Item"
        maxWidthClass="max-w-md"
      >
        <p className="text-sm text-walnut">
          Are you sure you want to remove{' '}
          <strong className="text-espresso">{deletingItem?.name}</strong> from the active menu?
          Past orders and receipts will remain preserved.
        </p>
        <div className="mt-6 flex justify-end gap-3">
          <Button variant="secondary" onClick={() => setDeletingItem(null)}>
            Cancel
          </Button>
          <Button variant="danger" isLoading={deletingBusy} onClick={handleConfirmDelete}>
            Delete Item
          </Button>
        </div>
      </Modal>

      {/* New Category Modal */}
      <Modal
        open={catModalOpen}
        onClose={() => setCatModalOpen(false)}
        title="Create Menu Category"
        maxWidthClass="max-w-md"
      >
        <form onSubmit={handleCreateCategory} className="space-y-4">
          <div>
            <label htmlFor="cat-name" className="block text-sm font-semibold text-espresso">
              Category Name *
            </label>
            <input
              id="cat-name"
              required
              value={newCatName}
              onChange={(e) => setNewCatName(e.target.value)}
              placeholder="e.g., Burgers & Sandwiches"
              className="mt-1 h-10 w-full rounded-xl border border-champagne bg-ivory px-3.5 text-sm text-espresso"
            />
          </div>
          <div>
            <label htmlFor="cat-desc" className="block text-sm font-semibold text-espresso">
              Description
            </label>
            <input
              id="cat-desc"
              value={newCatDesc}
              onChange={(e) => setNewCatDesc(e.target.value)}
              className="mt-1 h-10 w-full rounded-xl border border-champagne bg-ivory px-3.5 text-sm text-espresso"
            />
          </div>
          <div className="flex justify-end gap-3 pt-2">
            <Button type="button" variant="secondary" onClick={() => setCatModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" isLoading={savingCat}>
              Create Category
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

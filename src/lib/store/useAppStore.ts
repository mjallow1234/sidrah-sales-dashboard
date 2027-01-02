import { create } from 'zustand';
import type { Vendor } from '@/lib/types';

export interface RestockProductDraft {
  product_id: string;
  quantity: number;
  free_quantity: number;
  free_reason: string;
  cash_collected: number;
}

interface VisitDraft {
  vendor_id: string;
  product_id: string;
  sales_rep_id: string;
  unit_price: number;
  payment_method: string;
  payment_reference: string;
  cash_collected: number;
  cash_collector_user_id: string;
  cash_collection_date: string;
  stock_added: number;
  notes: string;
  payment_allocations: Array<{ product_id: string; amount: number }>;
  restock_products: RestockProductDraft[];
  restock_date: string;
}

function getLocalDateString(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

interface AppState {
  searchQuery: string;
  selectedVendorId: string;
  visitDraft: VisitDraft;
  errorMessage: string | null;
  setSearchQuery: (query: string) => void;
  setSelectedVendorId: (vendorId: string) => void;
  setVisitDraft: (draft: Partial<VisitDraft>) => void;
  resetVisitDraft: (vendorId: string) => void;
  setErrorMessage: (message: string | null) => void;
}

export const useAppStore = create<AppState>((set) => ({
  searchQuery: '',
  selectedVendorId: '',
  visitDraft: {
    vendor_id: '',
    product_id: '',
    sales_rep_id: '',
    unit_price: 0,
    payment_method: 'cash',
    payment_reference: '',
    cash_collected: 0,
    cash_collector_user_id: '',
    cash_collection_date: getLocalDateString(),
    stock_added: 0,
    notes: '',
    payment_allocations: [],
    restock_products: [],
    restock_date: getLocalDateString(),
  },
  errorMessage: null,
  setSearchQuery: (query) => set({ searchQuery: query }),
  setSelectedVendorId: (vendorId) => set({ selectedVendorId: vendorId }),
  setVisitDraft: (draft) => set((state) => ({ visitDraft: { ...state.visitDraft, ...draft } })),
  resetVisitDraft: (vendorId) =>
    set({
      visitDraft: {
        vendor_id: vendorId,
        product_id: '',
        sales_rep_id: '',
        unit_price: 0,
        payment_method: 'cash',
        payment_reference: '',
        cash_collected: 0,
        cash_collector_user_id: '',
        cash_collection_date: getLocalDateString(),
        stock_added: 0,
        notes: '',
        payment_allocations: [],
        restock_products: [],
        restock_date: getLocalDateString(),
      },
    }),
  setErrorMessage: (message) => set({ errorMessage: message }),
}));

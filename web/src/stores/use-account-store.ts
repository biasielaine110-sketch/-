import { create } from "zustand";

import type { BillingUser } from "@/lib/billing-client";

type AccountStore = {
    user: BillingUser | null;
    ready: boolean;
    setUser: (user: BillingUser | null) => void;
    setReady: (ready: boolean) => void;
};

export const useAccountStore = create<AccountStore>()((set) => ({
    user: null,
    ready: false,
    setUser: (user) => set({ user }),
    setReady: (ready) => set({ ready }),
}));

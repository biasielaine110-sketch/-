import { create } from "zustand";
import { persist } from "zustand/middleware";

import type { TextPromptEntry } from "@/constant/text-prompt-library";

const PERSONAL_PROMPT_LIBRARY_KEY = "infinite-canvas:personal-prompt-library-v1";

type PersonalPromptLibraryStore = {
    libraries: Record<string, TextPromptEntry[]>;
    setLibrary: (userId: string, prompts: TextPromptEntry[]) => void;
};

export const usePersonalPromptLibraryStore = create<PersonalPromptLibraryStore>()(
    persist(
        (set) => ({
            libraries: {},
            setLibrary: (userId, prompts) => {
                const id = String(userId || "").trim();
                if (!id) return;
                set((state) => ({ libraries: { ...state.libraries, [id]: prompts } }));
            },
        }),
        {
            name: PERSONAL_PROMPT_LIBRARY_KEY,
            partialize: (state) => ({ libraries: state.libraries }),
        },
    ),
);

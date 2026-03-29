import { create } from 'zustand'
import { persist } from 'zustand/middleware'

interface AppState {
  activeProjectId: string | null
  setActiveProject: (id: string | null) => void
}

export const useAppStore = create<AppState>()(
  persist(
    (set) => ({
      activeProjectId: null,
      setActiveProject: (id) => set({ activeProjectId: id }),
    }),
    {
      name: 'dialocus-store',
      partialize: (state) => ({
        activeProjectId: state.activeProjectId,
      }),
    },
  ),
)

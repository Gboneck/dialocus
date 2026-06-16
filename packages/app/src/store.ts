import { create } from 'zustand'
import { persist } from 'zustand/middleware'

interface AppState {
  activeProjectId: string | null
  setActiveProject: (id: string | null) => void

  // Mobile sidebar drawer (below `md`). Transient UI — not persisted.
  isSidebarOpen: boolean
  openSidebar: () => void
  closeSidebar: () => void
  toggleSidebar: () => void
}

export const useAppStore = create<AppState>()(
  persist(
    (set) => ({
      activeProjectId: null,
      setActiveProject: (id) => set({ activeProjectId: id }),

      isSidebarOpen: false,
      openSidebar: () => set({ isSidebarOpen: true }),
      closeSidebar: () => set({ isSidebarOpen: false }),
      toggleSidebar: () => set((state) => ({ isSidebarOpen: !state.isSidebarOpen })),
    }),
    {
      name: 'dialocus-store',
      partialize: (state) => ({
        activeProjectId: state.activeProjectId,
      }),
    },
  ),
)

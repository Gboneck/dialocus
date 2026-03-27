import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { ProviderName } from '@dialocus/shared'

interface AppState {
  activeProjectId: string | null
  activeThreadId: string | null
  activeProvider: ProviderName
  pendingScreenshots: Array<{ path: string; mimeType: string }>
  setActiveProject: (id: string | null) => void
  setActiveThread: (id: string | null) => void
  setActiveProvider: (provider: ProviderName) => void
  addScreenshot: (screenshot: { path: string; mimeType: string }) => void
  removeScreenshot: (path: string) => void
  clearScreenshots: () => void
}

export const useAppStore = create<AppState>()(
  persist(
    (set) => ({
      activeProjectId: null,
      activeThreadId: null,
      activeProvider: 'anthropic',
      pendingScreenshots: [],
      setActiveProject: (id) => set({ activeProjectId: id, activeThreadId: null }),
      setActiveThread: (id) => set({ activeThreadId: id }),
      setActiveProvider: (provider) => set({ activeProvider: provider }),
      addScreenshot: (screenshot) =>
        set((state) => ({
          pendingScreenshots: [...state.pendingScreenshots, screenshot],
        })),
      removeScreenshot: (path) =>
        set((state) => ({
          pendingScreenshots: state.pendingScreenshots.filter((s) => s.path !== path),
        })),
      clearScreenshots: () => set({ pendingScreenshots: [] }),
    }),
    {
      name: 'dialocus-store',
      partialize: (state) => ({
        activeProjectId: state.activeProjectId,
        activeProvider: state.activeProvider,
      }),
    },
  ),
)

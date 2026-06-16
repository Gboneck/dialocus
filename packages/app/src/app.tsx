import { useEffect } from 'react'
import { Outlet, Link, useRouterState } from '@tanstack/react-router'
import { Menu } from 'lucide-react'
import { ProjectSidebar } from './components/project-sidebar.js'
import { useAppStore } from './store.js'

export function App() {
  const isSidebarOpen = useAppStore((s) => s.isSidebarOpen)
  const toggleSidebar = useAppStore((s) => s.toggleSidebar)
  const closeSidebar = useAppStore((s) => s.closeSidebar)

  // Auto-close the mobile drawer whenever navigation changes the route. Single,
  // traceable close path for every project/thread/new-thread link in the sidebar.
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  useEffect(() => {
    closeSidebar()
  }, [pathname, closeSidebar])

  return (
    <div className="flex h-full">
      {/* Scrim — only below `md`, only when the drawer is open. Taps close it. */}
      {isSidebarOpen && (
        <div
          className="fixed inset-0 z-20 bg-black/50 md:hidden"
          onClick={closeSidebar}
        />
      )}

      {/* Sidebar: static column at `md`+, off-canvas drawer below `md`. */}
      <div
        className={`bg-gray-800 border-r border-gray-700 flex flex-col w-64
          md:static md:flex-shrink-0 md:translate-x-0
          fixed inset-y-0 left-0 z-30 transition-transform
          ${isSidebarOpen ? 'translate-x-0' : '-translate-x-full'}`}
      >
        {/* In-sidebar header — hidden on mobile (the top bar carries it there). */}
        <div className="p-3 border-b border-gray-700 hidden md:flex items-center justify-between">
          <Link to="/" className="text-lg font-bold text-white hover:text-gray-300">
            Dialocus
          </Link>
          <Link to="/settings" className="text-xs text-gray-400 hover:text-white px-2 py-1 rounded bg-gray-700">
            Settings
          </Link>
        </div>
        <ProjectSidebar />
      </div>

      {/* Main content */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Mobile top bar — replaces the in-sidebar header below `md`. */}
        <div className="md:hidden flex items-center gap-3 h-12 px-3 bg-gray-800 border-b border-gray-700">
          <button
            onClick={toggleSidebar}
            className="flex items-center justify-center w-9 h-9 -ml-1 rounded text-gray-300 hover:text-white hover:bg-gray-700"
            title="Open sidebar"
          >
            <Menu size={20} />
          </button>
          <Link to="/" className="text-lg font-bold text-white hover:text-gray-300">
            Dialocus
          </Link>
          <Link to="/settings" className="ml-auto text-xs text-gray-400 hover:text-white px-2 py-1 rounded bg-gray-700">
            Settings
          </Link>
        </div>
        {/* flex-1 + min-h-0 so route components (which use h-full) fill the area below the top bar without overflowing. */}
        <div className="flex-1 min-h-0">
          <Outlet />
        </div>
      </div>
    </div>
  )
}

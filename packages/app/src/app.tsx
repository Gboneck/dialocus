import { Outlet, Link } from '@tanstack/react-router'
import { ProjectSidebar } from './components/project-sidebar.js'

export function App() {
  return (
    <div className="flex h-full">
      {/* Sidebar */}
      <div className="w-64 flex-shrink-0 bg-gray-800 border-r border-gray-700 flex flex-col">
        <div className="p-3 border-b border-gray-700 flex items-center justify-between">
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
        <Outlet />
      </div>
    </div>
  )
}

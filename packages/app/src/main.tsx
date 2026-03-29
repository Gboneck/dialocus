import React from 'react'
import ReactDOM from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createRouter,
  createRootRoute,
  createRoute,
  redirect,
  Outlet,
} from '@tanstack/react-router'
import { App } from './app.js'
import { MessagePanel } from './components/message-panel.js'
import { ThreadSetupForm } from './components/thread-setup-form.js'
import { ContextLibrary } from './components/context-library.js'
import { ProjectSettings } from './components/project-settings.js'
import { GlobalSettings } from './components/global-settings.js'
import './index.css'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5000,
      retry: 1,
    },
  },
})

const rootRoute = createRootRoute({
  component: App,
})

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  beforeLoad: async () => {
    const res = await fetch('/api/projects')
    const projects = await res.json()
    if (projects.length > 0) {
      throw redirect({ to: '/projects/$projectId', params: { projectId: projects[0].id } })
    }
  },
  component: () => (
    <div className="flex items-center justify-center h-full text-gray-400">
      Create a project to get started
    </div>
  ),
})

const projectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/$projectId',
  component: () => (
    <div className="flex items-center justify-center h-full text-gray-500 text-sm">
      Select a thread or create one to get started
    </div>
  ),
})

const newThreadRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/$projectId/threads/new',
  component: ThreadSetupForm,
})

const threadRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/$projectId/threads/$threadId',
  component: MessagePanel,
})

const contextsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/contexts',
  component: ContextLibrary,
})

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/$projectId/settings',
  component: ProjectSettings,
})

const globalSettingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings',
  component: GlobalSettings,
})

const routeTree = rootRoute.addChildren([indexRoute, projectRoute, newThreadRoute, threadRoute, contextsRoute, settingsRoute, globalSettingsRoute])

const router = createRouter({ routeTree })

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </React.StrictMode>,
)

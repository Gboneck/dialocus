---
id: BE-001
title: Fastify server and project setup
status: todo
priority: high
---

Scaffold the backend: Fastify server, MongoDB connection, dev tooling.

## Acceptance criteria

- Fastify server starts on a configurable port
- MongoDB connection using native driver
- TypeScript strict mode, Zod for validation
- Dev script with hot reload
- Health check route at `GET /api/health`
- CORS configured to allow local frontend origin

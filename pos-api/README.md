# POS API (Node.js + TypeScript + SQLite Offline-First)

API principal multi-tenant para el Sistema POS Perú con base de datos local SQLite (modo WAL), correlativos atómicos (`BEGIN IMMEDIATE`), cifrado AES-256-GCM para credenciales SOL/certificados y cola resiliente hacia el microservicio PHP Greenter (`services/sunat-greenter`).

## Ejecutar en desarrollo
```powershell
cd "d:\SISTEMA POS\services\pos-api"
npm install
npm run dev
```

Al iniciar por primera vez crea automáticamente `./data/pos.sqlite` y carga datos demo:
- **Usuario Admin:** `admin@minegocio.pe`
- **Password:** `Admin123!`
- **RUC:** `20123456789`
- **Series:** `B001`, `F001`, `BC01`, `FC01`

## Ejecutar pruebas E2E
```powershell
npm run build
npm test
```

## Endpoints principales (Fase 1B)
- `GET /health`
- `POST /api/auth/login` | `GET /api/auth/me`
- `GET /api/productos?q=...` | `GET /api/productos?barcode=...` | `POST /api/productos`
- `GET /api/clientes?q=...` | `POST /api/clientes`
- `GET /api/caja/actual` | `POST /api/caja/abrir` | `POST /api/caja/cerrar`
- `POST /api/ventas` | `GET /api/ventas` | `GET /api/ventas/:id/ticket`
- `GET /api/empresa/series` | `PUT /api/empresa/sunat-config`
- `GET /api/sunat/comprobantes` | `POST /api/sunat/procesar-cola` | `POST /api/sunat/comprobantes/:id/reintentar`

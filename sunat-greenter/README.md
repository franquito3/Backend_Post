# Microservicio Tributario SUNAT (PHP + Greenter)

Microservicio stateless en PHP 8+ con `greenter/lite` para firmar XML UBL 2.1, extraer el `DigestValue` (`hash_cpe`), construir la cadena oficial del QR y enviar/reenviar comprobantes a SUNAT (Beta o Producción).

## Requisitos PHP
Asegúrate de tener habilitadas en `C:\PHP\php.ini` las extensiones:
- `extension=soap`
- `extension=zip`
- `extension=openssl`
- `extension=curl`

## Instalación y ejecución local
```powershell
cd "d:\SISTEMA POS\services\sunat-greenter"
Copy-Item .env.example .env
composer install
php -S 127.0.0.1:8081 -t public
```

## Endpoints
- `GET /health` — Verifica estado del servicio y extensiones PHP requeridas.
- `POST /emitir` — Construye UBL 2.1, firma XML, devuelve `hash_cpe` + `qr_cadena` + `xml_base64` y (si `solo_firmar: false`) envía a SUNAT.
- `POST /reenviar-xml` — Reintenta el envío a SUNAT con el mismo XML ya firmado (sin alterar correlativo ni firma).

## Prueba rápida
```powershell
.\examples\test_emitir.ps1 -CertPemPath "C:\ruta\a\tu\certificate.pem"
```

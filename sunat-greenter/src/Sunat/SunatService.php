<?php

declare(strict_types=1);

namespace PosSunat\Sunat;

use DOMDocument;
use DOMXPath;
use Greenter\Model\Response\BillResult;
use Greenter\Model\Sale\BaseSale;
use Greenter\Model\Sale\Invoice;
use Greenter\Model\Sale\Note;
use InvalidArgumentException;
use Throwable;

final class SunatService
{
    public function __construct(
        private readonly SeeFactory $seeFactory = new SeeFactory(),
        private readonly InvoiceBuilder $invoiceBuilder = new InvoiceBuilder(),
        private readonly NoteBuilder $noteBuilder = new NoteBuilder()
    ) {
    }

    /**
     * Firma el XML UBL 2.1, extrae DigestValue (hash_cpe), arma la cadena QR y opcionalmente envia a SUNAT.
     *
     * @param array<string, mixed> $payload
     * @return array<string, mixed>
     */
    public function emitir(array $payload): array
    {
        $opciones = is_array($payload['opciones'] ?? null) ? $payload['opciones'] : [];
        $entorno = (string) ($opciones['entorno'] ?? 'BETA');
        $soloFirmar = (bool) ($opciones['solo_firmar'] ?? false);

        $empresa = is_array($payload['empresa'] ?? null) ? $payload['empresa'] : [];
        $compData = is_array($payload['comprobante'] ?? null) ? $payload['comprobante'] : [];
        $tipoDoc = (string) ($compData['tipo_documento'] ?? '01');

        $sale = $tipoDoc === '07'
            ? $this->noteBuilder->build($payload)
            : $this->invoiceBuilder->build($payload);
        $saleClass = $tipoDoc === '07' ? Note::class : Invoice::class;

        $see = $this->seeFactory->create($empresa, $entorno, true);

        // 1. Siempre firmar primero para asegurar hash_cpe, QR y XML firmado incluso si falla la red
        $xmlSigned = $see->getXmlSigned($sale);
        if (!is_string($xmlSigned) || $xmlSigned === '') {
            throw new \RuntimeException('No se pudo generar o firmar el XML UBL 2.1.');
        }

        $nombreArchivo = $sale->getName();
        $hashCpe = $this->extractHashCpe($xmlSigned);
        $qrCadena = $this->buildQrString($sale, $hashCpe);
        $xmlBase64 = base64_encode($xmlSigned);

        if ($soloFirmar) {
            return [
                'ok' => true,
                'estado_sunat' => 'PENDIENTE',
                'nombre_archivo' => $nombreArchivo,
                'hash_cpe' => $hashCpe,
                'qr_cadena' => $qrCadena,
                'sunat' => [
                    'codigo' => null,
                    'descripcion' => 'XML firmado localmente. Pendiente de envio a SUNAT.',
                    'notas' => [],
                ],
                'archivos' => [
                    'xml_base64' => $xmlBase64,
                    'cdr_zip_base64' => null,
                ],
                'error' => null,
            ];
        }

        // 2. Enviar el mismo XML ya firmado (evita diferencias entre el QR impreso y lo enviado)
        try {
            $result = $see->sendXml($saleClass, $nombreArchivo, $xmlSigned);
            if (!$result instanceof BillResult) {
                throw new \RuntimeException('Respuesta inesperada del servicio SOAP de SUNAT.');
            }

            return $this->mapBillResult($result, $nombreArchivo, $hashCpe, $qrCadena, $xmlBase64);
        } catch (Throwable $e) {
            return [
                'ok' => false,
                'estado_sunat' => 'EXCEPCION',
                'nombre_archivo' => $nombreArchivo,
                'hash_cpe' => $hashCpe,
                'qr_cadena' => $qrCadena,
                'sunat' => [
                    'codigo' => 'NETWORK_EXCEPTION',
                    'descripcion' => 'No se pudo completar la comunicacion con SUNAT.',
                    'notas' => [],
                ],
                'archivos' => [
                    'xml_base64' => $xmlBase64,
                    'cdr_zip_base64' => null,
                ],
                'error' => [
                    'tipo' => 'NETWORK_OR_SUNAT_EXCEPTION',
                    'reintentable' => true,
                    'detalle' => $e->getMessage(),
                ],
            ];
        }
    }

    /**
     * Reintenta el envio a SUNAT usando exactamente el mismo XML firmado (sin regenerar correlativo ni firma).
     *
     * @param array<string, mixed> $payload
     * @return array<string, mixed>
     */
    public function reenviarXml(array $payload): array
    {
        $opciones = is_array($payload['opciones'] ?? null) ? $payload['opciones'] : [];
        $entorno = (string) ($opciones['entorno'] ?? 'BETA');
        $empresa = is_array($payload['empresa'] ?? null) ? $payload['empresa'] : [];

        $nombreArchivo = trim((string) ($payload['nombre_archivo'] ?? ''));
        $xmlBase64 = (string) ($payload['xml_base64'] ?? '');

        if ($nombreArchivo === '' || $xmlBase64 === '') {
            throw new InvalidArgumentException('nombre_archivo y xml_base64 son obligatorios para reenviar.');
        }

        $xmlSigned = base64_decode($xmlBase64, true);
        if ($xmlSigned === false || $xmlSigned === '') {
            throw new InvalidArgumentException('xml_base64 no es un Base64 valido.');
        }

        $hashCpe = $this->extractHashCpe($xmlSigned);
        $see = $this->seeFactory->create($empresa, $entorno, false);
        $saleClass = str_contains($nombreArchivo, '-07-') ? Note::class : Invoice::class;

        try {
            $result = $see->sendXml($saleClass, $nombreArchivo, $xmlSigned);
            if (!$result instanceof BillResult) {
                throw new \RuntimeException('Respuesta inesperada del servicio SOAP de SUNAT.');
            }

            return $this->mapBillResult($result, $nombreArchivo, $hashCpe, null, $xmlBase64);
        } catch (Throwable $e) {
            return [
                'ok' => false,
                'estado_sunat' => 'EXCEPCION',
                'nombre_archivo' => $nombreArchivo,
                'hash_cpe' => $hashCpe,
                'qr_cadena' => null,
                'sunat' => [
                    'codigo' => 'NETWORK_EXCEPTION',
                    'descripcion' => 'No se pudo completar el reenvio a SUNAT.',
                    'notas' => [],
                ],
                'archivos' => [
                    'xml_base64' => $xmlBase64,
                    'cdr_zip_base64' => null,
                ],
                'error' => [
                    'tipo' => 'NETWORK_OR_SUNAT_EXCEPTION',
                    'reintentable' => true,
                    'detalle' => $e->getMessage(),
                ],
            ];
        }
    }

    /**
     * @return array<string, mixed>
     */
    private function mapBillResult(
        BillResult $result,
        string $nombreArchivo,
        string $hashCpe,
        ?string $qrCadena,
        string $xmlBase64
    ): array {
        if ($result->isSuccess()) {
            $cdr = $result->getCdrResponse();
            $cdrZip = $result->getCdrZip();

            $codeRaw = $cdr ? (string) $cdr->getCode() : '0';
            $codeInt = is_numeric($codeRaw) ? (int) $codeRaw : -1;
            $descripcion = $cdr ? (string) $cdr->getDescription() : '';
            $notas = ($cdr && is_array($cdr->getNotes())) ? array_values($cdr->getNotes()) : [];

            $estado = match (true) {
                $codeInt === 0 && $notas === [] => 'ACEPTADA',
                $codeInt === 0 && $notas !== [] => 'OBSERVADA',
                $codeInt >= 2000 && $codeInt <= 3999 => 'RECHAZADA',
                default => 'EXCEPCION',
            };

            return [
                'ok' => in_array($estado, ['ACEPTADA', 'OBSERVADA'], true),
                'estado_sunat' => $estado,
                'nombre_archivo' => $nombreArchivo,
                'hash_cpe' => $hashCpe,
                'qr_cadena' => $qrCadena,
                'sunat' => [
                    'codigo' => $codeRaw,
                    'descripcion' => $descripcion,
                    'notas' => $notas,
                ],
                'archivos' => [
                    'xml_base64' => $xmlBase64,
                    'cdr_zip_base64' => $cdrZip !== null ? base64_encode($cdrZip) : null,
                ],
                'error' => null,
            ];
        }

        $error = $result->getError();
        $codeRaw = $error ? (string) $error->getCode() : 'UNKNOWN';
        $message = $error ? (string) $error->getMessage() : 'Error desconocido de SUNAT.';

        $isNumericCode = ctype_digit($codeRaw);
        $codeInt = $isNumericCode ? (int) $codeRaw : -1;
        $esRechazoDefinitivo = $codeInt >= 2000 && $codeInt <= 3999;

        return [
            'ok' => false,
            'estado_sunat' => $esRechazoDefinitivo ? 'RECHAZADA' : 'EXCEPCION',
            'nombre_archivo' => $nombreArchivo,
            'hash_cpe' => $hashCpe,
            'qr_cadena' => $qrCadena,
            'sunat' => [
                'codigo' => $codeRaw,
                'descripcion' => $message,
                'notas' => [],
            ],
            'archivos' => [
                'xml_base64' => $xmlBase64,
                'cdr_zip_base64' => null,
            ],
            'error' => [
                'tipo' => $esRechazoDefinitivo ? 'SUNAT_REJECTION' : 'SUNAT_OR_SOAP_EXCEPTION',
                'reintentable' => !$esRechazoDefinitivo,
                'detalle' => $message,
            ],
        ];
    }

    private function extractHashCpe(string $xmlSigned): string
    {
        $dom = new DOMDocument();
        $loaded = @$dom->loadXML($xmlSigned);
        if (!$loaded) {
            return '';
        }

        $xpath = new DOMXPath($dom);
        $xpath->registerNamespace('ds', 'http://www.w3.org/2000/09/xmldsig#');
        $node = $xpath->query('//ds:DigestValue')->item(0);

        return $node ? trim((string) $node->textContent) : '';
    }

    private function buildQrString(BaseSale $sale, string $hashCpe): string
    {
        $company = $sale->getCompany();
        $client = $sale->getClient();
        $fecha = $sale->getFechaEmision();

        $parts = [
            $company ? (string) $company->getRuc() : '',
            (string) $sale->getTipoDoc(),
            (string) $sale->getSerie(),
            (string) $sale->getCorrelativo(),
            number_format((float) $sale->getMtoIGV(), 2, '.', ''),
            number_format((float) $sale->getMtoImpVenta(), 2, '.', ''),
            $fecha ? $fecha->format('Y-m-d') : '',
            $client ? (string) $client->getTipoDoc() : '',
            $client ? (string) $client->getNumDoc() : '',
            $hashCpe,
            '',
        ];

        return implode('|', $parts);
    }
}

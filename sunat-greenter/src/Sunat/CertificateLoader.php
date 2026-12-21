<?php

declare(strict_types=1);

namespace PosSunat\Sunat;

use Greenter\XMLSecLibs\Certificate\X509Certificate;
use Greenter\XMLSecLibs\Certificate\X509ContentType;
use InvalidArgumentException;

final class CertificateLoader
{
    /**
     * Devuelve el contenido del certificado en formato PEM (en memoria, sin escribir archivos en disco).
     *
     * @param array<string, mixed> $certConfig
     */
    public function toPem(array $certConfig): string
    {
        $formato = strtoupper(trim((string) ($certConfig['formato'] ?? 'PEM')));
        $base64 = (string) ($certConfig['contenido_base64'] ?? '');

        if ($base64 === '') {
            throw new InvalidArgumentException('El certificado digital (contenido_base64) es obligatorio.');
        }

        $raw = base64_decode($base64, true);
        if ($raw === false || $raw === '') {
            throw new InvalidArgumentException('El certificado digital no tiene un Base64 valido.');
        }

        if ($formato === 'PEM') {
            return $raw;
        }

        if ($formato === 'PFX' || $formato === 'P12') {
            $password = (string) ($certConfig['clave'] ?? '');
            $certificate = new X509Certificate($raw, $password);

            return $certificate->export(X509ContentType::PEM);
        }

        throw new InvalidArgumentException("Formato de certificado no soportado: {$formato}. Use PEM o PFX.");
    }
}

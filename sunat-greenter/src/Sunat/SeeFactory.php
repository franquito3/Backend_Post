<?php

declare(strict_types=1);

namespace PosSunat\Sunat;

use Greenter\See;
use Greenter\Ws\Services\SunatEndpoints;
use InvalidArgumentException;

final class SeeFactory
{
    public function __construct(
        private readonly CertificateLoader $certificateLoader = new CertificateLoader()
    ) {
    }

    /**
     * Crea una instancia de Greenter\See configurada para el tenant (empresa) del request actual.
     *
     * @param array<string, mixed> $empresa
     * @param string $entorno BETA | PRODUCCION
     * @param bool $requireCertificate
     */
    public function create(array $empresa, string $entorno, bool $requireCertificate = true): See
    {
        $ruc = trim((string) ($empresa['ruc'] ?? ''));
        $sol = is_array($empresa['sol'] ?? null) ? $empresa['sol'] : [];
        $solUsuario = trim((string) ($sol['usuario'] ?? ''));
        $solClave = (string) ($sol['clave'] ?? '');

        if ($ruc === '' || $solUsuario === '' || $solClave === '') {
            throw new InvalidArgumentException('Faltan credenciales SOL (empresa.ruc, empresa.sol.usuario, empresa.sol.clave).');
        }

        $see = new See();
        $see->setService($this->resolveEndpoint($entorno));
        $see->setClaveSOL($ruc, $solUsuario, $solClave);

        if ($requireCertificate) {
            $certConfig = is_array($empresa['certificado'] ?? null) ? $empresa['certificado'] : [];
            $pem = $this->certificateLoader->toPem($certConfig);
            $see->setCertificate($pem);
        }

        return $see;
    }

    private function resolveEndpoint(string $entorno): string
    {
        return match (strtoupper(trim($entorno))) {
            'PRODUCCION', 'PROD' => SunatEndpoints::FE_PRODUCCION,
            'BETA', '' => SunatEndpoints::FE_BETA,
            default => throw new InvalidArgumentException("Entorno SUNAT no valido: {$entorno}. Use BETA o PRODUCCION."),
        };
    }
}

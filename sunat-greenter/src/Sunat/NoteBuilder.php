<?php

declare(strict_types=1);

namespace PosSunat\Sunat;

use DateTimeImmutable;
use Greenter\Model\Client\Client;
use Greenter\Model\Company\Address;
use Greenter\Model\Company\Company;
use Greenter\Model\Sale\Legend;
use Greenter\Model\Sale\Note;
use Greenter\Model\Sale\SaleDetail;
use InvalidArgumentException;

final class NoteBuilder
{
    /**
     * Construye una Nota de Credito (07) UBL 2.1 para Greenter.
     *
     * @param array<string, mixed> $payload
     */
    public function build(array $payload): Note
    {
        $empresaData = $this->requireArray($payload, 'empresa');
        $compData = $this->requireArray($payload, 'comprobante');
        $clienteData = $this->requireArray($compData, 'cliente');
        $totalesData = $this->requireArray($compData, 'totales');
        $itemsData = $this->requireArray($compData, 'items');
        $docAfectado = $this->requireArray($compData, 'documento_afectado');

        if ($itemsData === []) {
            throw new InvalidArgumentException('La nota de credito debe contener al menos un item.');
        }

        $fechaRaw = $this->requireString($compData, 'fecha_emision');
        try {
            $fechaEmision = new DateTimeImmutable($fechaRaw);
        } catch (\Exception) {
            throw new InvalidArgumentException("comprobante.fecha_emision invalida: {$fechaRaw}");
        }

        $dirData = is_array($empresaData['direccion'] ?? null) ? $empresaData['direccion'] : [];
        $company = (new Company())
            ->setRuc($this->requireString($empresaData, 'ruc'))
            ->setRazonSocial($this->requireString($empresaData, 'razon_social'))
            ->setNombreComercial((string) ($empresaData['nombre_comercial'] ?? $empresaData['razon_social']))
            ->setAddress(
                (new Address())
                    ->setUbigueo((string) ($dirData['ubigeo'] ?? '150101'))
                    ->setDepartamento((string) ($dirData['departamento'] ?? 'LIMA'))
                    ->setProvincia((string) ($dirData['provincia'] ?? 'LIMA'))
                    ->setDistrito((string) ($dirData['distrito'] ?? 'LIMA'))
                    ->setDireccion((string) ($dirData['direccion'] ?? '-'))
                    ->setCodLocal((string) ($dirData['codigo_local'] ?? '0000'))
            );

        $client = (new Client())
            ->setTipoDoc($this->requireString($clienteData, 'tipo_doc'))
            ->setNumDoc($this->requireString($clienteData, 'num_doc'))
            ->setRznSocial($this->requireString($clienteData, 'razon_social'));

        $note = (new Note())
            ->setUblVersion((string) ($compData['ubl_version'] ?? '2.1'))
            ->setTipoDoc('07')
            ->setSerie($this->requireString($compData, 'serie'))
            ->setCorrelativo($this->requireString($compData, 'correlativo'))
            ->setFechaEmision($fechaEmision)
            ->setTipDocAfectado($this->requireString($docAfectado, 'tipo_documento'))
            ->setNumDocfectado($this->requireString($docAfectado, 'serie_correlativo'))
            ->setCodMotivo((string) ($docAfectado['codigo_motivo'] ?? '01'))
            ->setDesMotivo((string) ($docAfectado['descripcion_motivo'] ?? 'ANULACION DE LA OPERACION'))
            ->setTipoMoneda((string) ($compData['tipo_moneda'] ?? 'PEN'))
            ->setCompany($company)
            ->setClient($client);

        $opGravadas = (float) ($totalesData['mto_oper_gravadas'] ?? 0);
        $opExoneradas = (float) ($totalesData['mto_oper_exoneradas'] ?? 0);
        $opInafectas = (float) ($totalesData['mto_oper_inafectas'] ?? 0);

        if ($opGravadas > 0) {
            $note->setMtoOperGravadas($opGravadas);
        }
        if ($opExoneradas > 0) {
            $note->setMtoOperExoneradas($opExoneradas);
        }
        if ($opInafectas > 0) {
            $note->setMtoOperInafectas($opInafectas);
        }

        $note
            ->setMtoIGV((float) ($totalesData['mto_igv'] ?? 0))
            ->setTotalImpuestos((float) ($totalesData['total_impuestos'] ?? 0))
            ->setMtoImpVenta((float) ($totalesData['mto_imp_venta'] ?? 0));

        $details = [];
        foreach ($itemsData as $item) {
            if (!is_array($item)) {
                continue;
            }
            $tipoAfectacion = (string) ($item['tipo_afectacion_igv'] ?? '10');
            $porcentajeIgv = isset($item['porcentaje_igv'])
                ? (float) $item['porcentaje_igv']
                : ($tipoAfectacion === '10' ? 18.0 : 0.0);

            $details[] = (new SaleDetail())
                ->setCodProducto((string) ($item['codigo'] ?? 'SIN-COD'))
                ->setUnidad((string) ($item['unidad'] ?? 'NIU'))
                ->setCantidad((float) ($item['cantidad'] ?? 1))
                ->setDescripcion($this->requireString($item, 'descripcion'))
                ->setMtoBaseIgv((float) ($item['mto_base_igv'] ?? 0))
                ->setPorcentajeIgv($porcentajeIgv)
                ->setIgv((float) ($item['igv'] ?? 0))
                ->setTipAfeIgv($tipoAfectacion)
                ->setTotalImpuestos((float) ($item['total_impuestos'] ?? 0))
                ->setMtoValorVenta((float) ($item['mto_valor_venta'] ?? 0))
                ->setMtoValorUnitario((float) ($item['mto_valor_unitario'] ?? 0))
                ->setMtoPrecioUnitario((float) ($item['mto_precio_unitario'] ?? 0));
        }
        $note->setDetails($details);

        $leyendasData = is_array($compData['leyendas'] ?? null) ? $compData['leyendas'] : [];
        $legends = [];
        foreach ($leyendasData as $leyenda) {
            if (!is_array($leyenda)) {
                continue;
            }
            $code = trim((string) ($leyenda['code'] ?? ''));
            $value = trim((string) ($leyenda['value'] ?? ''));
            if ($code !== '' && $value !== '') {
                $legends[] = (new Legend())->setCode($code)->setValue($value);
            }
        }
        if ($legends !== []) {
            $note->setLegends($legends);
        }

        return $note;
    }

    /**
     * @param array<string, mixed> $data
     * @return array<string, mixed>
     */
    private function requireArray(array $data, string $key): array
    {
        if (!isset($data[$key]) || !is_array($data[$key])) {
            throw new InvalidArgumentException("El campo '{$key}' es obligatorio.");
        }

        return $data[$key];
    }

    /**
     * @param array<string, mixed> $data
     */
    private function requireString(array $data, string $key): string
    {
        $value = trim((string) ($data[$key] ?? ''));
        if ($value === '') {
            throw new InvalidArgumentException("El campo '{$key}' es obligatorio.");
        }

        return $value;
    }
}

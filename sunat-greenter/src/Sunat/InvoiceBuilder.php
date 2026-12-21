<?php

declare(strict_types=1);

namespace PosSunat\Sunat;

use DateTimeImmutable;
use Greenter\Model\Client\Client;
use Greenter\Model\Company\Address;
use Greenter\Model\Company\Company;
use Greenter\Model\Sale\FormaPagos\FormaPagoContado;
use Greenter\Model\Sale\FormaPagos\FormaPagoCredito;
use Greenter\Model\Sale\Invoice;
use Greenter\Model\Sale\Legend;
use Greenter\Model\Sale\SaleDetail;
use InvalidArgumentException;

final class InvoiceBuilder
{
    /**
     * @param array<string, mixed> $payload
     */
    public function build(array $payload): Invoice
    {
        $empresaData = $this->requireArray($payload, 'empresa');
        $compData = $this->requireArray($payload, 'comprobante');
        $clienteData = $this->requireArray($compData, 'cliente');
        $totalesData = $this->requireArray($compData, 'totales');
        $itemsData = $this->requireArray($compData, 'items');

        if ($itemsData === []) {
            throw new InvalidArgumentException('El comprobante debe contener al menos un item en comprobante.items.');
        }

        $company = $this->buildCompany($empresaData);
        $client = $this->buildClient($clienteData);

        $tipoDoc = $this->requireString($compData, 'tipo_documento');
        if (!in_array($tipoDoc, ['01', '03'], true)) {
            throw new InvalidArgumentException("tipo_documento no soportado en Fase 1A: {$tipoDoc}. Use 01 (Factura) o 03 (Boleta).");
        }

        $fechaRaw = $this->requireString($compData, 'fecha_emision');
        try {
            $fechaEmision = new DateTimeImmutable($fechaRaw);
        } catch (\Exception $e) {
            throw new InvalidArgumentException("comprobante.fecha_emision invalida: {$fechaRaw}");
        }

        $formaPagoData = is_array($compData['forma_pago'] ?? null) ? $compData['forma_pago'] : ['tipo' => 'Contado'];
        $formaPagoTipo = strtolower((string) ($formaPagoData['tipo'] ?? 'Contado'));
        $formaPago = $formaPagoTipo === 'credito'
            ? new FormaPagoCredito((float) ($formaPagoData['monto'] ?? $totalesData['mto_imp_venta'] ?? 0))
            : new FormaPagoContado();

        $invoice = (new Invoice())
            ->setUblVersion((string) ($compData['ubl_version'] ?? '2.1'))
            ->setTipoOperacion((string) ($compData['tipo_operacion'] ?? '0101'))
            ->setTipoDoc($tipoDoc)
            ->setSerie($this->requireString($compData, 'serie'))
            ->setCorrelativo($this->requireString($compData, 'correlativo'))
            ->setFechaEmision($fechaEmision)
            ->setFormaPago($formaPago)
            ->setTipoMoneda((string) ($compData['tipo_moneda'] ?? 'PEN'))
            ->setCompany($company)
            ->setClient($client);

        $opGravadas = (float) ($totalesData['mto_oper_gravadas'] ?? 0);
        $opExoneradas = (float) ($totalesData['mto_oper_exoneradas'] ?? 0);
        $opInafectas = (float) ($totalesData['mto_oper_inafectas'] ?? 0);

        if ($opGravadas > 0) {
            $invoice->setMtoOperGravadas($opGravadas);
        }
        if ($opExoneradas > 0) {
            $invoice->setMtoOperExoneradas($opExoneradas);
        }
        if ($opInafectas > 0) {
            $invoice->setMtoOperInafectas($opInafectas);
        }

        $invoice
            ->setMtoIGV((float) ($totalesData['mto_igv'] ?? 0))
            ->setTotalImpuestos((float) ($totalesData['total_impuestos'] ?? 0))
            ->setValorVenta((float) ($totalesData['valor_venta'] ?? 0))
            ->setSubTotal((float) ($totalesData['sub_total'] ?? 0))
            ->setMtoImpVenta((float) ($totalesData['mto_imp_venta'] ?? 0));

        $details = [];
        foreach ($itemsData as $index => $item) {
            if (!is_array($item)) {
                throw new InvalidArgumentException("comprobante.items[{$index}] debe ser un objeto.");
            }
            $details[] = $this->buildDetail($item);
        }
        $invoice->setDetails($details);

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
            $invoice->setLegends($legends);
        }

        return $invoice;
    }

    /**
     * @param array<string, mixed> $empresaData
     */
    private function buildCompany(array $empresaData): Company
    {
        $dirData = is_array($empresaData['direccion'] ?? null) ? $empresaData['direccion'] : [];

        $address = (new Address())
            ->setUbigueo((string) ($dirData['ubigeo'] ?? '150101'))
            ->setDepartamento((string) ($dirData['departamento'] ?? 'LIMA'))
            ->setProvincia((string) ($dirData['provincia'] ?? 'LIMA'))
            ->setDistrito((string) ($dirData['distrito'] ?? 'LIMA'))
            ->setDireccion((string) ($dirData['direccion'] ?? '-'))
            ->setCodLocal((string) ($dirData['codigo_local'] ?? '0000'));

        return (new Company())
            ->setRuc($this->requireString($empresaData, 'ruc'))
            ->setRazonSocial($this->requireString($empresaData, 'razon_social'))
            ->setNombreComercial((string) ($empresaData['nombre_comercial'] ?? $empresaData['razon_social']))
            ->setAddress($address);
    }

    /**
     * @param array<string, mixed> $clienteData
     */
    private function buildClient(array $clienteData): Client
    {
        $client = (new Client())
            ->setTipoDoc($this->requireString($clienteData, 'tipo_doc'))
            ->setNumDoc($this->requireString($clienteData, 'num_doc'))
            ->setRznSocial($this->requireString($clienteData, 'razon_social'));

        $direccion = trim((string) ($clienteData['direccion'] ?? ''));
        if ($direccion !== '') {
            $client->setAddress((new Address())->setDireccion($direccion));
        }

        return $client;
    }

    /**
     * @param array<string, mixed> $item
     */
    private function buildDetail(array $item): SaleDetail
    {
        $tipoAfectacion = (string) ($item['tipo_afectacion_igv'] ?? '10');
        $porcentajeIgv = isset($item['porcentaje_igv'])
            ? (float) $item['porcentaje_igv']
            : ($tipoAfectacion === '10' ? 18.0 : 0.0);

        return (new SaleDetail())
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

    /**
     * @param array<string, mixed> $data
     * @return array<string, mixed>
     */
    private function requireArray(array $data, string $key): array
    {
        if (!isset($data[$key]) || !is_array($data[$key])) {
            throw new InvalidArgumentException("El campo '{$key}' es obligatorio y debe ser un objeto/lista.");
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

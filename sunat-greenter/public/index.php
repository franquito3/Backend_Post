<?php

declare(strict_types=1);

require_once __DIR__ . '/../vendor/autoload.php';

use PosSunat\Config\Env;
use PosSunat\Http\JsonResponse;
use PosSunat\Sunat\SunatService;

Env::load(__DIR__ . '/../.env');

$method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
$uriPath = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
$path = rtrim($uriPath, '/') ?: '/';

// Endpoint publico de salud
if ($method === 'GET' && $path === '/health') {
    JsonResponse::send([
        'ok' => true,
        'service' => 'sunat-greenter',
        'php_version' => PHP_VERSION,
        'extensions' => [
            'soap' => extension_loaded('soap'),
            'zip' => extension_loaded('zip'),
            'openssl' => extension_loaded('openssl'),
            'dom' => extension_loaded('dom'),
        ],
    ]);
}

// Proteccion por token interno para endpoints de emision
$expectedToken = Env::get('INTERNAL_API_TOKEN');
if ($expectedToken !== null) {
    $providedToken = $_SERVER['HTTP_X_INTERNAL_TOKEN'] ?? '';
    if (!hash_equals($expectedToken, (string) $providedToken)) {
        JsonResponse::send([
            'ok' => false,
            'error' => [
                'tipo' => 'UNAUTHORIZED',
                'detalle' => 'Token interno invalido o ausente (X-Internal-Token).',
            ],
        ], 401);
    }
}

$readJsonBody = static function (): array {
    $raw = file_get_contents('php://input');
    if ($raw === false || trim($raw) === '') {
        throw new InvalidArgumentException('El cuerpo de la solicitud JSON esta vacio.');
    }

    $decoded = json_decode($raw, true);
    if (!is_array($decoded)) {
        throw new InvalidArgumentException('JSON invalido: ' . json_last_error_msg());
    }

    return $decoded;
};

try {
    $sunatService = new SunatService();

    if ($method === 'POST' && $path === '/emitir') {
        $payload = $readJsonBody();
        $response = $sunatService->emitir($payload);
        JsonResponse::send($response, 200);
    }

    if ($method === 'POST' && $path === '/reenviar-xml') {
        $payload = $readJsonBody();
        $response = $sunatService->reenviarXml($payload);
        JsonResponse::send($response, 200);
    }

    JsonResponse::send([
        'ok' => false,
        'error' => [
            'tipo' => 'NOT_FOUND',
            'detalle' => "Ruta no encontrada: {$method} {$path}",
        ],
    ], 404);
} catch (InvalidArgumentException $e) {
    JsonResponse::send([
        'ok' => false,
        'error' => [
            'tipo' => 'VALIDATION_ERROR',
            'reintentable' => false,
            'detalle' => $e->getMessage(),
        ],
    ], 400);
} catch (Throwable $e) {
    $debug = Env::bool('APP_DEBUG', false);
    JsonResponse::send([
        'ok' => false,
        'error' => [
            'tipo' => 'INTERNAL_ERROR',
            'reintentable' => false,
            'detalle' => $debug ? $e->getMessage() : 'Error interno en el motor tributario.',
        ],
    ], 500);
}

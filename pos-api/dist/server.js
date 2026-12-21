import { loadEnv } from './config/env.js';
import { buildApp } from './app.js';
import { seedDemoData } from './infrastructure/db/seed.js';
async function main() {
    const env = loadEnv();
    const { app, db, cipher, sunatQueueService } = await buildApp(env);
    // Asegura empresa, sucursal, series y usuario demo en la primera ejecucion local
    seedDemoData(db, cipher);
    let workerTimer = null;
    if (env.SUNAT_WORKER_INTERVAL_MS > 0) {
        let running = false;
        workerTimer = setInterval(async () => {
            if (running)
                return;
            running = true;
            try {
                await sunatQueueService.procesarColaPendiente();
            }
            catch (err) {
                app.log.error({ err }, 'Error en worker de cola SUNAT');
            }
            finally {
                running = false;
            }
        }, env.SUNAT_WORKER_INTERVAL_MS);
    }
    app.addHook('onClose', async () => {
        if (workerTimer)
            clearInterval(workerTimer);
    });
    await app.listen({ port: env.PORT, host: env.HOST });
}
main().catch((err) => {
    console.error('Error fatal al iniciar pos-api:', err);
    process.exit(1);
});

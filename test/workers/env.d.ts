declare namespace Cloudflare {
  // Types `exports.default` in the tests as this app's worker
  interface GlobalProps {
    mainModule: typeof import('../../src/worker.js')
  }
  interface Env {
    DB: D1Database
    API_KEYS: string
    CALLBACK_SIGNING_KEY: string
    DEVICES: DurableObjectNamespace<import('../../src/devices/cloudflare/hub.js').DeviceHub>
    TEST_MIGRATIONS: import('cloudflare:test').D1Migration[]
  }
}

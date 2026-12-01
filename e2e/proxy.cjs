// Maps Supabase's hosted URL layout (/realtime/v1/...) onto a local Realtime server (/socket/...),
// and sets the Host header the server uses to pick the tenant.
const http = require('http'), net = require('net')
const TARGET = 4000, TENANT_HOST = 'realtime-dev.localhost'
const rewrite = (url) => url.replace(/^\/realtime\/v1\//, '/socket/').replace(/^\/socket\/api\//, '/api/')
const server = http.createServer((req, res) => {
  const p = http.request({ host: '127.0.0.1', port: TARGET, path: rewrite(req.url), method: req.method, headers: { ...req.headers, host: TENANT_HOST } }, (r) => { res.writeHead(r.statusCode, { ...r.headers, 'access-control-allow-origin': '*' }); r.pipe(res) })
  p.on('error', () => res.destroy()); req.pipe(p)
})
server.on('upgrade', (req, sock, head) => {
  const up = net.connect(TARGET, '127.0.0.1', () => {
    const headers = { ...req.headers, host: TENANT_HOST }
    up.write(`GET ${rewrite(req.url)} HTTP/1.1\r\n` + Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join('\r\n') + '\r\n\r\n')
    up.write(head); up.pipe(sock); sock.pipe(up)
  })
  const kill = () => { up.destroy(); sock.destroy() }
  up.on('error', kill); sock.on('error', kill)
  // Test hook: track sockets so a test can cut every connection to simulate a network drop.
  ;(global.socks ||= new Set()).add(sock); sock.on('close', () => global.socks.delete(sock))
})
// POST /__drop cuts all websocket connections (simulated network blip).
const ctl = http.createServer((req, res) => { if (req.url === '/__drop') { const n = global.socks?.size ?? 0; global.socks?.forEach((s) => s.destroy()); res.end(String(n)) } else res.end('?') })
server.listen(8100, () => console.log('proxy on 8100')); ctl.listen(8101)

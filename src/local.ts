import { createServer } from 'node:http'
import app from './index.js'

const port = Number(process.env.PORT ?? 4100)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT')
const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, app)
server.keepAliveTimeout = 5_000
server.listen(port, '127.0.0.1', () => console.log('007X API listening at http://127.0.0.1:' + port))

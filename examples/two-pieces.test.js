// A message can arrive in two pieces.
const { test } = require('node:test')
const assert = require('node:assert')
const net = require('node:net')

test('answers with the sum', async () => {
  const server = net.createServer(socket => {
    socket.on('data', data => {
      const { a, b } = JSON.parse(data)
      socket.end(String(a + b))
    })
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  const client = net.connect(server.address().port, '127.0.0.1')
  client.write(JSON.stringify({ a: 2, b: 3 }))
  const answer = await new Promise((done, fail) => {
    client.on('data', data => done(String(data)))
    client.on('error', fail)
  })
  server.close()
  assert.equal(answer, '5')
})

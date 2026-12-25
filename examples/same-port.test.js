// Cannot run twice at the same time, because both runs want the same port.
const { test } = require('node:test')
const assert = require('node:assert')
const http = require('node:http')

test('says hello', async () => {
  const server = http.createServer((_, answer) => answer.end('hello'))
  await new Promise((done, fail) => server.on('error', fail).listen(34127, done))
  const answer = await fetch('http://localhost:34127')
  assert.equal(await answer.text(), 'hello')
  server.close()
})

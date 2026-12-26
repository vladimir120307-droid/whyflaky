# whyflaky

Finds out why a Node.js test fails only sometimes, and proves it.

[![Two runners on a track: the file is written before the timer goes off and the test passes, then the disk takes 44 ms longer and it fails](docs/race.gif)](https://vladimir120307-droid.github.io/whyflaky/)

Most flaky tests are races that nearly always end the same way. `whyflaky` runs your test again and again, and every time one thing is slower, later or busier than usual. As soon as the test fails, it looks for the smallest change that is enough and for whatever overtook it:

```
$ npx whyflaky node --test examples/slow-disk.test.js

93 runs in 14 s. Without any change all 23 passed.

The test fails when fs.writeFile of cart.json takes longer than 44 ms. Usually it takes 4 ms. Then the timer of 50 ms goes off first.

    examples/slow-disk.test.js:15  fs.writeFile(path.join(folder, 'cart.json'), JSON.stringify(this.items), () => {})
    examples/slow-disk.test.js:21  await sleep(50)

    passes  fs.writeFile of cart.js…  ━━━━━━━━━●
            timer of 50 ms            ━━━━━━━━━━━●
    fails   fs.writeFile of cart.js…  ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━●
            timer of 50 ms            ━━━━━━━━━━●

    Unexpected end of JSON input
    at examples/slow-disk.test.js:22

    Proof: 10 of 10 runs fail like this, 0 of 10 without it, 0 of 10 if the other one waits too.
```

You change the code and ask `npx whyflaky again`. It repeats exactly what made the test fail and tells you whether it still does.

## Use it

In your project, with Node 22 or newer:

```
npm install --save-dev --allow-remote=all https://github.com/vladimir120307-droid/whyflaky/releases/latest/download/whyflaky.tgz

npx whyflaky node --test test/cart.test.js
npx whyflaky npx jest cart
npx whyflaky npx vitest run cart
npx whyflaky npx mocha test/cart.spec.js
```

Everything after `whyflaky` is the command that you use anyway. It works with every test runner that runs in Node, nothing in your code has to change, and nothing leaves your computer. One test file at a time gives the quickest answer.

`--time 60` is how many seconds it looks for reasons, `--jobs` how many tests run at once, `--json` is for other programs, and `whyflaky again --once` shows one failing run with all its output, for example for a debugger.

## What it tries

Every change is something that also happens on its own, so every failure it finds can happen to you.

| What is different | Where you meet it | Example |
| --- | --- | --- |
| A file, a request, a name lookup, a program or a worker takes longer | slow disk, slow network | [slow-disk](examples/slow-disk.test.js), [two-answers](examples/two-answers.test.js) |
| Data arrives in two pieces | every network | [two-pieces](examples/two-pieces.test.js) |
| The computer is busy just before something is handled or the clock is read | a full CI machine | [busy-computer](examples/busy-computer.test.js), [time-limit](examples/time-limit.test.js) |
| Several runs at once | parallel tests | [same-port](examples/same-port.test.js) |
| A folder is listed in another order | another file system | [file-order](examples/file-order.test.js) |
| Another day, another hour, another time zone | the end of a month, New Year, a colleague abroad | [month-end](examples/month-end.test.js) |
| Other random numbers | one run in a hundred | [short-id](examples/short-id.test.js) |
| Everything else is faster than a timer, or a timer goes off a millisecond early | a new computer | |

What Node promises stays that way. Data on one connection, for example, keeps its order.

## Does it find real bugs?

I took 20 tests that their authors had called flaky and repaired later, went back to the version before the repair, and gave `whyflaky` 60 seconds for each (Linux, Node 24, 28 threads). They come from the history of well-known projects; the few that I could not get to run are left out. In 12 of them it names what the authors changed in the end:

| Test | What whyflaky says | What the authors did |
| --- | --- | --- |
| luxon, `toRelativeCalendar` | fails on the last day of a month | [another answer for that day](https://github.com/moment/luxon/commit/918cecdd2) |
| mocha, `--exit` | fails when it runs several times at once, all of them want port 55554 | [any free port](https://github.com/mochajs/mocha/commit/430901f69) |
| undici, deduplicate | a request arrives 11 ms later, then `await sleep(20)` is over first | [replaced the `sleep(20)`](https://github.com/nodejs/undici/commit/688748ac2) |
| fastify, async hooks | an answer comes after the end of the test, 19 of 21 assertions | [waits for all six steps](https://github.com/fastify/fastify/commit/750976cc4) |
| fastify, trust proxy | the last request overtakes the others, 21 of 31 assertions | [waits for all three](https://github.com/fastify/fastify/commit/f2b4f16d5) |
| fastify, `onListen` | looking up `localhost` takes longer than 47 ms | [removed the limit of 50 ms](https://github.com/fastify/fastify/commit/6c8e09550) |
| fastify, pipelining | a request arrives 0.6 ms later and another one gets ECONNREFUSED | [accepts ECONNREFUSED](https://github.com/fastify/fastify/commit/55c484150) |
| got, timeouts | the computer is busy for 71 ms before the timer of 500 ms | [a larger margin](https://github.com/sindresorhus/got/commit/0863bcd5e) |
| ky, retries | the timer of 400 ms is slower, so there are fewer attempts | [asks for two attempts at least](https://github.com/sindresorhus/ky/commit/f37e82cda) |
| ky, total timeout | the same with the timer of 200 ms | [a clock that the test controls](https://github.com/sindresorhus/ky/commit/1feef4d07) |
| ky, hanging body | the computer is busy for 46 ms before the clock is read, no attempt is left | [allows no attempt](https://github.com/sindresorhus/ky/commit/4ba8c15fe) |
| sonic-boom, `flushSync` | `fs.write` races with the reading of the file | [the first write waits](https://github.com/pinojs/sonic-boom/commit/fef0013bb) |

In 3 it found another way to break the test or its neighbours ([undici](https://github.com/nodejs/undici/commit/6e042f7bd), [thread-stream](https://github.com/pinojs/thread-stream/commit/06e8abb15), [execa](https://github.com/sindresorhus/execa/commit/522654a66)), and in 5 nothing (undici [1](https://github.com/nodejs/undici/commit/2fb132cee), [2](https://github.com/nodejs/undici/commit/644516522), ws [1](https://github.com/websockets/ws/commit/726abc3d1), [2](https://github.com/websockets/ws/commit/fd3c64cbd), which fails only on Windows, and [pino](https://github.com/pinojs/pino/commit/e5f17ae4d)). That was one attempt for each test. The test of pino is a matter of luck: in most of the later attempts `whyflaky` did find a reason.

The luxon test has a second half. It was repaired in June 2020, and the repaired version still failed on one day of the year. The authors [repaired that](https://github.com/moment/luxon/commit/42a469997) in January 2025. Asked about the version of 2020, `whyflaky` says after a minute and a half:

```
The test fails on 31 December, every year.

    Expected: "next month" Received: "next year"
```

## What it can't do

- It sees what goes through Node. For a browser, a database server or a program in another language it can delay the answer, but it does not know what happens inside.
- It does not find errors that come from another operating system, another version of Node or too little memory.
- If a test only fails after another test, give it a command that runs both.
- It needs a test that passes most of the time and some patience: a test that takes 5 seconds needs several minutes. Use `--time 300`.
- With two causes at the same time it usually names only one. Fix it and start again.

## How it works

`whyflaky` starts your command with a small file that Node loads first. It wraps the parts of Node that take time, writes down when every operation began and ended and which line of your code asked for it, and holds back one of them if it is told to. A failure is then narrowed down to the smallest delay. To find out what overtook the slow operation, it compares the order of events in runs that pass and runs that fail, and holds back the suspects as well: if the test passes again, that was the one.

`npm test` runs it on every example and checks that it names the right reason.

MIT license

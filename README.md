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

<!-- REAL -->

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

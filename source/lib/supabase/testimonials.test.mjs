// What a testimonial quote may hold once it is cleaned (docs/05).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sanitizeQuote } from './testimonials.ts'

// What is left may open or close only the four allowed tags.
const ALLOWED = /<(?:\/?(?:strong|em|mark)|br)>/g
const markupLeft = (html) => html.replace(ALLOWED, '').match(/<[a-zA-Z/!?]/g) ?? []

test('the formatting a quote may use is kept, without attributes', () => {
  assert.equal(sanitizeQuote('<b class="x">Bold</b>, <i>soft</i> and <mark>marked</mark>'), '<strong>Bold</strong>, <em>soft</em> and <mark>marked</mark>')
  assert.equal(sanitizeQuote('One<br/>two<br />three<BR>four'), 'One<br>two<br>three<br>four')
  assert.equal(sanitizeQuote('<p>Plain <span>words</span></p>'), 'Plain words')
  assert.equal(sanitizeQuote('See <a href="https://example.com/work">our <b>work</b></a>.'), 'See our <strong>work</strong>.')
})

test('ordinary text is left as typed', () => {
  for (const text of ['', 'We <3 this team', '5 < 6 and 7 > 2', 'Fish & chips', 'a <- b']) {
    assert.equal(sanitizeQuote(text), text)
  }
})

test('an address typed in angle brackets stays readable', () => {
  assert.equal(sanitizeQuote('Mail me <jane@example.com> any time'), 'Mail me &lt;jane@example.com> any time')
  assert.equal(sanitizeQuote('See <https://example.com/work>'), 'See &lt;https://example.com/work>')
})

test('a long quote is cleaned at once', () => {
  const started = performance.now()
  for (const piece of ['<a', '<a ', '<b/', '</p', '<<', '< ']) sanitizeQuote(piece.repeat(5000))
  assert.ok(performance.now() - started < 2000)
})

test('input is checked more strictly: a quote holds the allowed formatting and text', () => {
  const names = ['a', 'b', 'img', 'svg', 'math', 'p', 'br', 'strong', 'script', 'style', 'iframe', 'x-y', 'h1']
  const gaps = ['', ' ', '\t', '\n', '\f', '/', ' / ', '//']
  const ends = ['>', '/>', ' >', '']
  for (const name of names) for (const gap of gaps) for (const end of ends) {
    for (const open of ['<', '</', '<<', '<<x>', '<!', '<?']) {
      const quote = `Great ${open}${name}${gap}title=y${end} work`
      const out = sanitizeQuote(quote)
      assert.deepEqual(markupLeft(out), [], `${JSON.stringify(quote)} came out as ${JSON.stringify(out)}`)
      assert.equal(sanitizeQuote(out), out, 'cleaning a clean quote changes nothing')
    }
  }
})

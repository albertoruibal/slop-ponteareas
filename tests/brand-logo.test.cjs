const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');

const html = readFileSync(join(__dirname, '../index.html'), 'utf8');
const css = readFileSync(join(__dirname, '../css/style.css'), 'utf8');

test('the Centola Coder logo leads the top-left brand panel', () => {
  const header = html.match(/<header class="hud hud-top-left">([\s\S]*?)<\/header>/);
  assert.ok(header, 'top-left HUD header exists');
  const logo = header[1].indexOf('<span class="cc-logo"');
  const title = header[1].indexOf('<h1>');
  assert.ok(logo !== -1, 'the brand panel carries the logo mark');
  assert.ok(title !== -1 && logo < title, 'the logo sits before the title');
  assert.match(header[1], /aria-label="Centola Coder"/);
  assert.doesNotMatch(header[1], /class="transit-bullet"/, 'the logo replaces the PO roundel in the brand panel');
});

test('the logo stays visible at its compact mark size in the HUD', () => {
  assert.match(css, /\.cc-logo\s*\{[^}]*width:\s*34px;[^}]*height:\s*34px;/);
  assert.match(css, /\.cc-logo-c\s*\{[^}]*stroke:\s*var\(--taxi\);/);
  const mobile = css.slice(css.indexOf('@media (max-width: 820px)'));
  assert.match(mobile, /\.cc-logo\s*\{\s*width:\s*30px;/, 'small screens shrink the logo instead of hiding it');
});

test('the frame rate sits below the brand instead of over it', () => {
  const header = html.match(/<header class="hud hud-top-left">([\s\S]*?)<\/header>/);
  assert.ok(header, 'top-left HUD header exists');
  assert.match(header[1], /<div id="hud-fps"><\/div>/, 'the frame rate lives in the top-left stack');
  const fps = css.match(/#hud-fps\s*\{([^}]*)\}/);
  assert.ok(fps, 'the frame rate has a style rule');
  assert.doesNotMatch(fps[1], /position:\s*fixed/, 'the frame rate flows under the brand rather than pinning over it');
  const topLeft = css.match(/\.hud-top-left\s*\{([^}]*)\}/);
  assert.ok(topLeft && /flex-direction:\s*column/.test(topLeft[1]), 'the brand and frame rate stack vertically');
  assert.match(header[1], /<\/div>\s*<div id="hud-fps"><\/div>\s*$/, 'the frame rate follows the brand panel');
});

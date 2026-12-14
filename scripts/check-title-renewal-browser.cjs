const assert = require('node:assert/strict');
const { mkdir } = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const url = process.env.TITLE_BROWSER_URL || 'http://127.0.0.1:4173/';
const output = path.resolve(process.env.TITLE_BROWSER_OUTPUT || '../preview/title-renewal');
const action = (page, name) => page.locator(`[data-action="${name}"]`);

async function saves(page) {
  return page.evaluate(async () => {
    const { createStorage } = await import('./src/storage.js');
    const { contentForRun } = await import('./src/content/catalog.js');
    const { validateRun } = await import('./src/engine.js');
    const storage = createStorage({ validateRun: run => validateRun(run, contentForRun(run)) });
    await storage.open();
    return {
      slots: await storage.listSlots(),
      reader: await storage.getReaderProfile(),
      records: await storage.listChronicles(),
    };
  });
}

async function verifyIllustration(page, portrait) {
  const art = action(page, 'title-enter').locator('img');
  const file = portrait ? 'title-portrait.png' : 'title-no-buttons.webp';
  await page.waitForFunction(file => {
    const img = document.querySelector('.title-enter img');
    return img?.complete && img.naturalWidth > 0 && new URL(img.currentSrc).pathname.endsWith('/' + file);
  }, file);
  const image = await art.evaluate(async img => {
    await img.decode();
    const box = img.getBoundingClientRect();
    return {
      naturalRatio: img.naturalWidth / img.naturalHeight,
      ratio: box.width / box.height,
      viewportWidth: innerWidth,
      width: box.width,
      visible: box.left >= -1 && box.right <= innerWidth + 1 && box.top >= -1 && box.bottom <= innerHeight + 1,
    };
  });
  assert.ok(image.visible && Math.abs(image.ratio - image.naturalRatio) < .002, JSON.stringify(image));
  assert.equal(image.naturalRatio < 1, portrait);
  assert.equal(await page.locator('#title-enter-hint').isVisible(), !portrait);
  if (portrait && image.viewportWidth === 390) assert.ok(image.width >= 389, JSON.stringify(image));
}

async function verifyViewport(browser, name, viewport, mobile, completed) {
  const context = await browser.newContext({
    viewport, isMobile: mobile, hasTouch: mobile, reducedMotion: mobile ? 'reduce' : 'no-preference',
  });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', response => {
      if (response.status() >= 400) errors.push(`${response.status()} ${response.url()}`);
    });
    await page.goto(url);
    const enter = action(page, 'title-enter');
    await verifyIllustration(page, mobile);
    assert.equal(await page.locator('h1, .app-header').count(), 0);
    await page.screenshot({path: path.join(output, `${name}-illustration.png`)});
    if (mobile) {
      const landscape = {width: viewport.height, height: viewport.width};
      await page.setViewportSize(landscape);
      await verifyIllustration(page, false);
      await page.screenshot({path: path.join(output, 'mobile-landscape-illustration.png')});
      await enter.tap();
      await page.locator('.title-page h1').waitFor();
      await action(page, 'title-illustration').tap();
      await verifyIllustration(page, false);
      await page.setViewportSize(viewport);
      await verifyIllustration(page, true);
    }
    if (mobile) {
      await enter.tap();
      assert.equal(await page.locator('.title-entry').evaluate(el => el.getAnimations().length), 0);
    } else {
      const fade = await enter.evaluate(button => {
        for (let i = 0; i < 8; i++) button.click();
        const animations = button.closest('main').getAnimations();
        return animations.map(animation => animation.effect.getTiming().duration);
      });
      assert.deepEqual(fade, [150]);
    }
    const heading = page.locator('.title-page h1');
    await heading.waitFor();
    if (!mobile) {
      const fade = await heading.evaluate(el => {
        const view = el.closest('main');
        return {inert: view.inert, durations: view.getAnimations().map(a => a.effect.getTiming().duration)};
      });
      assert.deepEqual(fade, {inert:true, durations:[220]});
    }
    await page.waitForFunction(() => document.activeElement?.matches('.title-page h1'));
    assert.equal(await heading.evaluate(el => el === document.activeElement), true);
    assert.equal(await action(page, 'continue').isDisabled(), true);
    assert.equal(await action(page, 'chronicles').count(), 0);
    await action(page, 'saves').click();
    await action(page, 'load-slot').first().waitFor();
    assert.equal(await action(page, 'load-slot').count(), 4);
    assert.equal(await page.locator('[data-action="load-slot"]:enabled').count(), 0);
    await page.keyboard.press('Escape');
    await action(page, 'title-illustration').click();
    await enter.waitFor();
    await page.waitForFunction(() => document.activeElement?.matches('[data-action="title-enter"]'));
    assert.equal(await enter.evaluate(el => el === document.activeElement), true);
    await page.keyboard.press('Enter');
    await heading.waitFor();
    await action(page, 'new').click();
    await page.locator('.app-header').waitFor();
    const firstSave = await saves(page);
    assert.equal(firstSave.slots.auto.run.position.phase, 'intro');
    await action(page, 'title').click();
    await action(page, 'accept-confirm').click();
    await heading.waitFor();
    assert.equal(await enter.count(), 0);
    await action(page, 'new').click();
    await page.locator('[role="dialog"]').waitFor();
    assert.match(await page.locator('[role="dialog"]').innerText(), /オートセーブ.*置き換え/);
    await action(page, 'cancel-confirm').click();
    assert.deepEqual(await saves(page), firstSave);
    await action(page, 'continue').click();
    await action(page, 'accept-confirm').click();
    await page.locator('.app-header').waitFor();
    assert.deepEqual((await saves(page)).slots.auto.run, firstSave.slots.auto.run);

    // Prepare a legal completion through the same storage API as the game.
    await page.evaluate(async run => {
      const { createStorage } = await import('./src/storage.js');
      const { contentForRun } = await import('./src/content/catalog.js');
      const { validateRun, buildEndingRecord } = await import('./src/engine.js');
      const storage = createStorage({
        validateRun: state => validateRun(state, contentForRun(state)),
        contentStatus: 'reviewed',
      });
      await storage.open();
      const snapshot = (await storage.listSlots()).auto.run;
      await storage.saveManual('manual1', snapshot, {expectedRevision: await storage.getRevision()});
      await storage.recordCompletion(run, buildEndingRecord(run, contentForRun(run)), {
        expectedRevision: await storage.getRevision(),
      });
    }, completed);
    await page.reload();
    await page.keyboard.press('Tab');
    await enter.waitFor();
    await enter.press('Space');
    await heading.waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await heading.evaluate(el => Promise.all(el.closest('main').getAnimations().map(animation => animation.finished)));
    await page.screenshot({path: path.join(output, `${name}-menu.png`), fullPage:true});
    const before = await saves(page);
    await action(page, 'chronicles').click();
    await page.locator('.chronicle-card').waitFor();
    await action(page, 'chronicles-title').click();
    await heading.waitFor();
    assert.deepEqual(await saves(page), before);

    await action(page, 'continue').click();
    await action(page, 'accept-confirm').click();
    await page.locator('.fin-page').waitFor();
    await action(page, 'fin-title').click();
    await heading.waitFor();
    assert.equal(await enter.count(), 0);

    await action(page, 'saves').click();
    await page.locator('[data-action="load-slot"][data-id="manual1"]').click();
    assert.match(await page.locator('[role="dialog"]').innerText(), /保存した地点へ戻る/);
    await action(page, 'accept-confirm').click();
    await page.locator('.app-header').waitFor();
    const loaded = await saves(page);
    assert.deepEqual(loaded.slots.auto.run, before.slots.manual1.run);
    assert.deepEqual(loaded.slots.manual1, before.slots.manual1);
    assert.deepEqual(loaded.records, before.records);
    assert.deepEqual(loaded.reader, before.reader);
    assert.deepEqual(errors, []);
    console.log(`${name} ${viewport.width}px: illustration, input, menu and save/chronicle flows passed`);
  } finally {
    await context.close();
  }
}

(async () => {
  const { defaultContent } = await import('../src/content/catalog.js');
  const { transition } = await import('../src/engine.js');
  const { endingRun } = await import('../tests/helpers/ending.js');
  const finalPage = endingRun(71, 'commander.rosemond', defaultContent);
  finalPage.position = {phase:'ending', sceneId:defaultContent.officialEnding.lastSceneId, blockIndex:0};
  const completed = transition(finalPage, {type:'ACK_TEXT'}, defaultContent);
  await mkdir(output, {recursive:true});
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: ['--no-sandbox'],
  });
  try {
    await verifyViewport(browser, 'pc', {width:1440,height:900}, false, completed);
    await verifyViewport(browser, 'mobile', {width:390,height:844}, true, completed);
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

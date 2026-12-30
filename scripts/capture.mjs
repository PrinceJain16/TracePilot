import {chromium} from '@playwright/test';
import {readFile,mkdir} from 'node:fs/promises';

const account=JSON.parse(await readFile('data/verification-account.json','utf8'));
const project=process.env.TRACEPILOT_PROJECT_ID;
if(!project) throw new Error('Set TRACEPILOT_PROJECT_ID to an authorized verification project');
await mkdir('docs/screenshots',{recursive:true});
const browser=await chromium.launch();
try {
  const page=await browser.newPage({viewport:{width:1440,height:1000},deviceScaleFactor:1});
  await page.goto(process.env.TRACEPILOT_UI_URL || 'http://127.0.0.1:5173');
  await page.getByLabel('Email').fill(account.email);
  await page.getByLabel('Password').fill(account.password);
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await page.getByLabel('Selected project').selectOption(project);
  await page.getByRole('heading',{name:'Service overview'}).waitFor();
  await page.getByRole('heading',{name:'Traffic signals'}).waitFor({timeout:15000});
  await page.getByLabel('Time range').selectOption('1h');
  await page.getByRole('button',{name:'Latency',exact:true}).click();
  await page.screenshot({path:'docs/screenshots/overview.png'});
  await page.getByRole('link',{name:'Telemetry',exact:true}).click();
  await page.getByLabel('Record kind').selectOption('trace');
  await page.getByRole('button',{name:'Inspect'}).first().click();
  await page.getByRole('heading',{name:'Record details'}).waitFor();
  await page.screenshot({path:'docs/screenshots/trace.png',fullPage:true});
  await page.getByRole('link',{name:'Knowledge base'}).click();
  await page.getByRole('heading',{name:'Knowledge workspace'}).waitFor();
  await page.getByText('Generation',{exact:false}).first().waitFor();
  await page.getByLabel('Documentation question').fill('What should be checked before increasing the database pool capacity?');
  await page.getByRole('button',{name:'Send',exact:true}).click();
  await page.locator('.turn').first().waitFor({timeout:180000});
  await page.screenshot({path:'docs/screenshots/knowledge.png',fullPage:true});
  await page.getByRole('link',{name:'Project setup'}).click();
  await page.getByRole('heading',{name:'Instrument your application'}).waitFor();
  await page.screenshot({path:'docs/screenshots/setup.png',fullPage:true});
} finally {await browser.close();}

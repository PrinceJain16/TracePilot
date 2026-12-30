import { test, expect } from '@playwright/test';
import {projectFixture,seedRecord} from './fixtures';

test('project configuration, real telemetry and knowledge workflows',async({page})=>{
  const {project,headers}=await projectFixture(page);
  await seedRecord(page,project.id,headers,true);
  await page.reload();
  await page.getByRole('link',{name:'Telemetry',exact:true}).click();
  await expect(page.getByText('No matching records.')).toBeVisible();
  await page.getByLabel('Traffic source').selectOption('sample');
  await expect(page.getByText('Database connection pool exhausted')).toBeVisible();
  await seedRecord(page,project.id,headers);
  await page.getByLabel('Traffic source').selectOption('all');
  await page.getByRole('button',{name:'Refresh'}).click();
  await page.getByRole('button',{name:'Inspect'}).first().click();
  await expect(page.getByRole('heading',{name:'Record details'})).toBeVisible();
  await page.getByRole('button',{name:'Close'}).click();
  await page.getByRole('button',{name:'Service map'}).click();
  await expect(page.getByRole('heading',{name:'Service dependencies'})).toBeVisible();
  await page.getByRole('link',{name:'Projects',exact:true}).click();
  await page.getByRole('button',{name:'Configure'}).click();
  await page.getByPlaceholder('Environment name').fill('staging');
  await page.getByRole('button',{name:'Add environment'}).click();
  await expect(page.getByText('staging',{exact:true})).toBeVisible();
  await page.getByRole('link',{name:'Integrations'}).click();
  await page.getByRole('button',{name:'Create key'}).click();
  await expect(page.locator('pre').filter({hasText:'tp_'})).toBeVisible();
  await page.getByRole('button',{name:'Revoke'}).click();
  await page.getByRole('link',{name:'Knowledge base'}).click();
  await page.getByRole('button',{name:'Documents',exact:true}).click();
  await page.getByRole('button',{name:'Upload document'}).click();
  await page.getByLabel('Document name').fill('Runbook');
  await page.getByLabel('Text content').fill('Checkout stores orders in PostgreSQL.');
  await page.getByRole('button',{name:'Start indexing'}).click();
  await expect(page.locator('.directory-row').filter({hasText:'Runbook'})).toContainText('Completed',{timeout:120000});
  await page.getByRole('button',{name:'Assistant',exact:true}).click();
  await page.getByLabel('Documentation question').fill('Where does checkout store orders?');
  await page.getByRole('button',{name:'Send',exact:true}).click();
  await expect(page.locator('.turn').first()).toBeVisible({timeout:180000});
  await page.getByRole('button',{name:'Retrieval evaluation'}).click();
  await page.getByLabel('Evaluation query').fill('Where are orders stored?');
  await page.getByLabel('Runbook').check();
  await page.getByRole('button',{name:'Run evaluation'}).click();
  await expect(page.getByText('Precision@3')).toBeVisible({timeout:180000});
});

test('mobile navigation and sign out remain accessible',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await projectFixture(page);
  for(const name of ['Projects','Telemetry','Incidents','Knowledge base','Integrations','Settings','Project setup','Overview']) {
    await page.getByRole('link',{name,exact:true}).click();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBeTruthy();
  }
  await page.getByRole('button',{name:'Sign out'}).first().click();
  await expect(page.getByRole('button',{name:'Sign in',exact:true})).toBeVisible();
});

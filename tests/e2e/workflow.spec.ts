import {test,expect} from '@playwright/test';
import {projectFixture,seedRecord} from './fixtures';

test('incident investigation uses recorded evidence',async({page})=>{
  const {project,headers}=await projectFixture(page);
  await seedRecord(page,project.id,headers);
  await page.getByRole('link',{name:'Incidents',exact:true}).click();
  await page.getByRole('button',{name:/orders: database connection pool exhausted/i}).click();
  await page.getByLabel('Incident status').selectOption('Investigating');
  await page.getByPlaceholder('Add a timeline note').fill('Investigating pool saturation');
  await page.getByRole('button',{name:'Add note'}).click();
  await expect(page.getByText('Investigating pool saturation')).toBeVisible();
  await page.getByRole('button',{name:'Run investigation'}).click();
  await expect(page.getByRole('heading',{name:'Potential root causes'})).toBeVisible({timeout:180000});
  await page.getByPlaceholder('Ask about this investigation').fill('What database error was recorded?');
  await page.getByRole('button',{name:'Ask',exact:true}).click();
  await expect(page.getByText('Answer provider ·',{exact:false})).toBeVisible({timeout:180000});
});

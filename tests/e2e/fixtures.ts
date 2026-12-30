import { test, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';

export async function projectFixture(page:Page) {
  const email='browser-'+randomUUID()+'@example.test',password=randomUUID();
  const registration=await page.request.post('/api/auth/register',{data:{email,password,workspace:'Browser workspace'}});
  expect(registration.ok()).toBeTruthy();
  const {access}=await registration.json();
  const headers={Authorization:'Bearer '+access};
  const [workspace]=await (await page.request.get('/api/workspaces',{headers})).json();
  const project=await (await page.request.post('/api/projects',{headers,data:{name:'Browser verification',description:'Isolated test fixture',workspace:workspace.id}})).json();
  await page.context().clearCookies();
  await page.goto('/');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Service overview'})).toBeVisible();
  await expect(page.getByLabel('Selected project')).toHaveValue(project.id);
  return {project,headers};
}
export async function seedRecord(page:Page,project:string,headers:Record<string,string>,sample=false) {
  const response=await page.request.post('/api/projects/'+project+'/samples',{headers,data:{
    service:'orders',environment:'verification',kind:'log',message:'Database connection pool exhausted',
    duration_ms:0,status:'error',source:sample?'sample':'application'}});
  expect(response.status()).toBe(201);
  return response.json();
}

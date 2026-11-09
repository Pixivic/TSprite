from pathlib import Path
import os
import base64
import io
import json
from PIL import Image, ImageChops
from playwright.sync_api import sync_playwright

root=Path(__file__).resolve().parents[1]
html=(root/'web/index.html').read_text('utf-8')
baseline_path = Path(os.environ.get('TSPRITE_V9_BASELINE_HTML','')) if os.environ.get('TSPRITE_V9_BASELINE_HTML') else None
baseline = baseline_path.read_text('utf-8') if baseline_path and baseline_path.exists() else None
folder_path=r'C:\Pictures\Pixel Studio\Terraria\Content'
state={'path':'','chosen':0,'saved':[]}

mock_desktop='''
export const isDesktop = true;
export const getNativeFolder = () => window.testGetFolder();
export const chooseNativeFolder = () => window.testChooseFolder();
export const saveNativeOutput = async (blob,filename) => {
  await window.testSaveOutput(filename, Array.from(new Uint8Array(await blob.arrayBuffer())));
  return 'folder';
};
export const keepDesktopAlive = () => {};
'''
start=html.index('<script type="importmap">')
end=html.index('</script>',start)
importmap=json.loads(html[start+len('<script type="importmap">'):end])
importmap['imports']['#desktop']='data:text/javascript;base64,'+base64.b64encode(mock_desktop.encode()).decode()
html_test=html[:start]+'<script type="importmap">'+json.dumps(importmap,separators=(',',':'))+html[end:]

def get_folder():return {'path':state['path'],'available':True}
def choose_folder():
 state['chosen']+=1
 state['path']=folder_path
 return {'path':folder_path,'available':True}
def save_output(name,data):state['saved'].append((name,bytes(data)))

with sync_playwright() as playwright:
 browser=playwright.chromium.launch(headless=True,executable_path='/usr/bin/chromium',args=['--no-sandbox'])
 def new_page():
  page=browser.new_page(viewport={'width':1535,'height':910},accept_downloads=True)
  page.expose_function('testGetFolder',get_folder)
  page.expose_function('testChooseFolder',choose_folder)
  page.expose_function('testSaveOutput',save_output)
  page.set_content(html_test)
  return page
 page=new_page()
 problems=[]
 page.on('pageerror',lambda e:problems.append(str(e)))
 page.wait_for_function("document.getElementById('output-path').value==='Downloads'")
 assert page.locator('#output-path').input_value()=='Downloads'
 assert page.locator('#scale-operation').input_value()=='descale'
 assert page.locator('#tile-tab').is_visible()
 assert page.locator('.brand-credit').inner_text()=='By Pixivic'
 page.locator('#choose-output-folder').click()
 page.wait_for_function("document.getElementById('output-path').value.includes('Terraria')")
 assert page.locator('#output-path').input_value()==folder_path
 assert state['chosen']==1
 page.close()
 page=new_page()
 page.on('pageerror',lambda e:problems.append(str(e)))
 page.wait_for_function("document.getElementById('output-path').value.includes('Terraria')")
 assert page.locator('#output-path').input_value()==folder_path
 assert state['chosen']==1, 'restoring the path must not reopen the picker'
 page.locator('#file-input').set_input_files(str(root/'tests/fixture16.png'))
 page.locator('#run').click()
 page.wait_for_function("document.querySelector('#status').textContent.includes('Saved 1 PNG')",timeout=10000)
 assert state['saved'][0][0].endswith('.png')
 assert state['saved'][0][1][:8]==bytes([137,80,78,71,13,10,26,10])
 page.locator('#export').click()
 page.wait_for_function("document.querySelector('#status').textContent.includes('ZIP saved')",timeout=10000)
 assert state['saved'][1][0].endswith('.zip') and state['saved'][1][1][:2]==b'PK'
 page.locator('#tile-tab').click()
 assert page.locator('#tile-edge').count()==0
 assert page.get_by_text('Left / top').count()==0
 assert page.locator('#tile-scale').input_value()=='2'
 page.locator('#tile-operation').select_option('separate')
 page.locator('#tile-fill').select_option('pink')
 page.locator('#file-input').set_input_files(str(root/'tests/fixture16.png'))
 page.locator('#run').click()
 page.wait_for_function("document.querySelectorAll('.file-status')[0]?.textContent === 'Done'",timeout=10000)
 assert len(state['saved'])==3
 assert state['saved'][2][0].endswith('_separated.png')
 separated=Image.open(io.BytesIO(state['saved'][2][1])).convert('RGBA')
 assert separated.size==(18,18)
 assert separated.getpixel((17,17))==(255,20,147,255), 'pink trailing gaps must be preserved'
 page.locator('#tile-operation').select_option('stitch')
 page.locator('#clear').click()
 page.locator('#file-input').set_input_files({
  'name':'separated.png',
  'mimeType':'image/png',
  'buffer':state['saved'][2][1],
 })
 page.locator('#run').click()
 page.wait_for_function("document.querySelector('#status').textContent.includes('Saved 1 PNG')",timeout=10000)
 stitched=Image.open(io.BytesIO(state['saved'][3][1])).convert('RGBA')
 assert stitched.size==(16,16), 'stitch must restore the original tile size without an offset'
 assert not problems,problems
 if baseline is not None:
  first=browser.new_page(viewport={'width':1535,'height':910})
  first.set_content(baseline)
  second=browser.new_page(viewport={'width':1535,'height':910})
  second.set_content(html)
  first.wait_for_timeout(400);second.wait_for_timeout(400)
  a=Image.open(io.BytesIO(first.screenshot())).convert('RGB')
  b=Image.open(io.BytesIO(second.screenshot())).convert('RGB')
  assert a.size==b.size
  bounds=ImageChops.difference(a,b).getbbox()
  assert bounds is not None
  assert bounds[1]>560, f'Unintended visual changes outside folder field: {bounds}'
  print('Visual regression matches v9 apart from the folder default:', bounds)
 print('PASS: Downloads default, full path, reopening, PNG/ZIP/tile saving')
 browser.close()

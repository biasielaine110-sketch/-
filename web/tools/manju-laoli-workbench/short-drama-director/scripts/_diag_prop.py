import pathlib, json, sys, re, urllib.request
root = pathlib.Path(r'D:\Ai\老李漫剧\short-drama-director\scripts')
md = pathlib.Path(r'D:\Ai\漫剧剧集库\第03集_街坊的闲话\05_项目主档.md')
sys.path.insert(0, str(root))
import board_studio as bs

try:
    d = json.loads(urllib.request.urlopen('http://127.0.0.1:8765/api/state', timeout=3).read().decode('utf-8'))
    st = d.get('state', d)
    print('SERVICE=UP | 挂图=', len(st.get('asset_files', {})))
except Exception as e:
    print('SERVICE=DOWN', type(e).__name__)
    st = json.loads(pathlib.Path(r'D:\Ai\漫剧剧集库\第03集_街坊的闲话\05_项目主档_studio\studio_state.json').read_text(encoding='utf-8'))
af = st.get('asset_files', {})

p = bs.StudioProject(md)
print('=== 当前主档道具提示词(PRP) ===')
for a in p.data.get('merged_assets', []):
    c = str(a.get('code', ''))
    if c.startswith('PRP'):
        print('---', c, a.get('name'), '| file=', af.get(c, {}).get('file'))
        print(a.get('prompt'))
        print()

print('=== 源头 _prop_prompt 与 LLM_ENRICH_PROMPT 道具约束 ===')
L = (root / 'locks_master_builder.py').read_text(encoding='utf-8').splitlines()
for i, l in enumerate(L, 1):
    if any(k in l for k in ['def _prop_prompt', 'props 只列', 'props：', '负向清单', '纯静物', '严禁出现任何人物', '的账本', '的欠条', '的笔记本', '的小本', 'props 只']):
        print('%5d| %s' % (i, l[:240]))

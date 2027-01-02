# -*- coding: utf-8 -*-
"""一次性落地道具提示词去人物归属 + 重出 12 张道具图。带断言，失败即停。"""
import pathlib, sys, re, json, shutil, datetime, time

ROOT = pathlib.Path(r'D:\Ai\老李漫剧\short-drama-director\scripts')
MD = pathlib.Path(r'D:\Ai\漫剧剧集库\第03集_街坊的闲话\05_项目主档.md')
BASE = pathlib.Path(r'D:\Ai\漫剧剧集库\第03集_街坊的闲话\05_项目主档_studio')
ST_P = BASE / 'studio_state.json'
AD = BASE / 'assets'
sys.path.insert(0, str(ROOT))
import locks_master_builder as lmb
import board_studio as bs

CARD = '12 · 80/90年代怀旧实拍'
BASE_STYLE = '真人实拍'

# 1) 读 P2 表 12 道具原始 desc
lines = MD.read_text(encoding='utf-8').splitlines()
p2 = {}
for l in lines:
    m = re.match(r'\|\s*@PRP-([^\s|]+)\s*\|\s*([^|]+)\|\s*([^|]+)\|\s*图(\d+)\s*\|\s*([^|]+)\|', l)
    if m:
        p2[m.group(1).strip()] = m.group(5).strip()
assert len(p2) == 12, f'P2 道具数不是 12：{len(p2)}'

# 2) 生成新提示词并 dry-run 校验
new_prompt = {}
for nm, desc in p2.items():
    np = lmb._prop_prompt(nm, desc, CARD, BASE_STYLE)
    assert '严禁出现任何人物' in np, f'{nm} 缺无人物约束'
    new_prompt[nm] = np
    mm = re.search(re.escape(nm) + r'：(.+?)\s*负向清单', np)
    print('NEW', nm, '->', (mm.group(1) if mm else '??')[:140], flush=True)

# 3) 备份主档与 state
ts = datetime.datetime.now().strftime('%Y%m%d_%H%M%S')
bak_md = MD.with_name(MD.name + '.bak-before-prop-content-' + ts)
bak_st = ST_P.with_name(ST_P.name + '.bak-before-prop-content-' + ts)
shutil.copy2(MD, bak_md)
shutil.copy2(ST_P, bak_st)
print('BACKUP', bak_md.name, bak_st.name, flush=True)

# 4) 重写 12 个道具提示词块内的提示词行
out = []
i = 0
replaced = 0
while i < len(lines):
    l = lines[i]
    m = re.match(r'###\s*图(\d+)\s*·\s*([^（]+)（@PRP-([^\s·]+)', l)
    if m:
        nm = m.group(3).strip()
        out.append(l)
        i += 1
        if i < len(lines) and lines[i].strip().startswith('```'):
            out.append(lines[i]); i += 1
            assert nm in new_prompt, f'道具块 {nm} 不在 P2 表'
            out.append(new_prompt[nm])
            replaced += 1
            while i < len(lines) and lines[i].strip() != '```':
                i += 1
            out.append(lines[i]); i += 1  # closing fence
            continue
        continue
    out.append(l)
    i += 1
assert replaced == 12, f'替换道具块数不是 12：{replaced}'
MD.write_text('\n'.join(out) + '\n', encoding='utf-8')
print('MD_WRITTEN replaced=', replaced, flush=True)

# 5) 备份旧道具图 + 清掉 PRP 挂图映射（用磁盘 state，服务已停）
st = json.loads(ST_P.read_text(encoding='utf-8'))
af = st['asset_files']
bdir = BASE / ('_old_prop_content_' + ts)
bdir.mkdir(exist_ok=True)
prp_codes = [k for k in af if k.upper().startswith('PRP')]
for k in prp_codes:
    fn = af[k].get('file')
    if fn and (AD / fn).exists():
        shutil.copy2(AD / fn, bdir / fn)
for k in prp_codes:
    af.pop(k, None)
ov = st.get('asset_prompts_override') or {}
for k in list(ov.keys()):
    if k.upper().startswith('PRP'):
        ov.pop(k, None)
tmp = ST_P.with_suffix('.json.tmp')
tmp.write_text(json.dumps(st, ensure_ascii=False, indent=2), encoding='utf-8')
tmp.replace(ST_P)
print('OLD_PROPS_BACKUP', bdir.name, '| cleared', len(prp_codes), flush=True)

# 6) 按新提示词重出 12 张道具图
p = bs.StudioProject(MD)
c = p._channel('image')
print('IMAGE_CHANNEL', c.get('channel_name'), c.get('base_url'), c.get('model'), flush=True)
prp_assets = [a for a in p.data.get('merged_assets', []) if str(a.get('code', '')).startswith('PRP')]
assert len(prp_assets) == 12, f'重出道具数不是 12：{len(prp_assets)}'
ok = 0
for a in prp_assets:
    code = a['code']
    pr = (p.state.get('asset_prompts_override') or {}).get(code) or a.get('prompt')
    deps = a.get('deps') or []
    t0 = time.time()
    try:
        fn = p.call_image_api(code, pr, deps)
        print('OK', code, a.get('name'), fn, round(time.time() - t0, 1), 's',
              (p.assets_dir / fn).stat().st_size // 1024, 'KB', flush=True)
        ok += 1
    except Exception as e:
        print('FAIL', code, type(e).__name__, str(e)[:300], flush=True)
    p.save_state()
print('REGEN_DONE ok=', ok, '/', len(prp_assets), flush=True)

# 7) 清理失败 PRP job
st2 = json.loads(ST_P.read_text(encoding='utf-8'))
jobs = st2.get('jobs') or []
rem = [j for j in jobs if j.get('kind') == 'image' and j.get('status') == 'failed'
       and str(j.get('target', '')).startswith('PRP')]
st2['jobs'] = [j for j in jobs if j not in rem]
tmp = ST_P.with_suffix('.json.tmp')
tmp.write_text(json.dumps(st2, ensure_ascii=False, indent=2), encoding='utf-8')
tmp.replace(ST_P)
print('CLEARED_FAIL_JOBS', len(rem), '| FINAL_PRP=',
      [k for k in st2['asset_files'] if k.upper().startswith('PRP')], flush=True)

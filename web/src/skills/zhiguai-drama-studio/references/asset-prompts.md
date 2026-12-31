# 资产图提示词规范 v3.0（3D怪诞双图制 × 即梦中文 / MJ v8.2 双轨 × 零反向词）

本文件针对 v2.0 出图跑偏的三大病根做了彻底重构：
1. **介质彻底纠偏**：用「风格化三维怪诞雕塑 CG（Stylized 3D Caricature CG）× 写实级皮肤织物微材质」取代“香港电影棚拍真人”，让人物一眼就是《丑狐》的怪诞木偶雕塑味，不再退化成普通真人演员；
2. **正向提示词 100% 纯正向**：彻底清空正向提示词里的“禁止农妇/禁止张嘴哭闹/禁止普通路人脸”，全部移入 `【独立负面提示词】`，根除 DiT/即梦反向触发效应；
3. **人物默认「高稳双图制」**：把原本容易糊脸崩比例的 4 合 1 四视图，升级为 **图 A（16:9 或 3:4 怪诞定妆半身大特写，专锁脸模、发饰与神韵）＋ 图 B（16:9 规范三列板/三视图，专锁全身头身比与服装结构）**，大幅提升即梦与 MJ 的成图精度与后续视频锁脸稳定性。

---

## 一、人物资产提示词（轨 1 · 即梦 / 中文生图默认轨）

### 1. 图 A：主定妆半身大特写（核心锁脸锚点 · 强烈推荐必出）

> **设计原则**：特写神态必须**冷静、诡秘、微抿嘴唇或克制浅笑**，确保后续视频锁脸不卡死在歪嘴哭脸上；绝不写“棚拍真人剧照”，全程锁定 3D 风格化怪诞雕塑 CG 渲染＋写实皮肤微材质。

```text
【正向提示词】
风格化三维怪诞国风志怪CG角色定妆半身肖像，16:9横版电影构图（或按需3:4竖版），纯净深墨青灰无缝柔和背景。画面居中呈现[角色定位与姓名]胸口以上的冷静定妆半身特写，神态克制诡秘极具中式戏曲张力，[标志性冷静神态与手势：如微微垂眸斜睨镜头、嘴唇轻抿带一丝神秘凉意 / 双手合十于胸前、目光冷峻直视 / 神色沉静睿智、嘴角微噙沧桑浅笑]。
风格化怪诞雕塑骨相：[严格按style-bible.md四类公式展开纯正向几何比例：例如夸张艺术化3D木偶雕塑感头骨结构、极度纤细修长的天鹅颈、极端瘦削锋利的倒三角尖下巴与立体高耸颧骨、极宽眼窝配细长斜飞上挑的吊梢狐狸眼、红晕微染的眼尾、精致艳红樱桃小嘴与下唇正下方清晰黑美人痣 / 或极端瘦窄拉长的倒梯形瘦马脸、极高耸粗黑带锐利倒V折角的浓眉、狭长冷眼、偏大外张招风耳与细瘦脖颈]。
写实级微材质与华丽戏曲服化：尽管人物造型为夸张3D风格化雕塑比例，但表面材质极度写实精细——可见皮肤细腻毛孔、次表面通透质感与眼底湿润反光；[高饱和复古华丽发饰与领口服装细节：如高耸乌黑唐宋双发髻斜插氧化暗金牡丹花钗与细长红珠流苏步摇，身着浓郁朱红织金暗纹交领广袖长袍配素白轻纱领缘 / 或天然粗麻亮姜黄交领僧衣斜披深褐暗纹粗麻袈裟，颈挂硕大油润包浆深褐木佛珠]。
光学与氛围布光：柔和暖琥珀主光自侧前方立体勾勒夸张面部颧骨与鼻梁起伏，暗侧带一抹极微弱的冷翡翠青轮廓光分离发丝与肩线，90年代35mm复古电影胶片柔和光晕晕染与细腻自然胶片颗粒，画质澄澈通透。

【独立负面提示词】（如平台支持负面栏则填入，绝不写进正向栏）
普通写实真人演员摄影，现代圆润网红脸，甜美磨皮少女脸，廉价现代影楼塑料雪纺，灰暗破旧农妇粗布棉袄，张大嘴痛哭扭曲表情，杂乱背景，文字，水印，边框，画面裁切残缺。
```

### 2. 图 B：16:9 规范三视图 / 无头三列板（专锁全身头身比与服装结构）

> **选型说明**：
> - **默认推荐「正/侧/背等高全身三视图」**（与图 A 大特写配套组成高稳双图，像素全给全身服装、长裙/袈裟垂坠与瘦长身段，不挤占空间）；
> - **若用户只想出 1 张单图同时兼顾脸与全身**，改用 **JAC 规范无头三列板**（左列领口以下正面无头全身＋中列含头背面全身＋右列正脸特写，足底共线对齐），彻底避免 4 合 1 糊脸。

```text
【正向提示词 · 全身三视图（与图A配套，强烈推荐）】
风格化三维怪诞国风志怪CG角色全身三视图设定板，16:9横版构图，纯净深青灰无缝纯色背景。在同一画面内从左到右等高并排整齐展示同一角色的三个完整全身站立视图：左列为正面全身立像、中列为正侧面全身立像、右列为背面全身立像，三个视图头顶与鞋底严格对齐同一水平基线，人物头身比例、夸张3D雕塑脸骨、细长脖颈、发饰、服装层次与鞋履在三个角度下完全严密一致。
角色怪诞比例与身段：[简明复述同图A的3D夸张雕塑脸模与修长纤瘦/清癯直角肩古画身段比例]。
华丽复古戏曲古装全貌：[写清从头到脚完整层次：发髻步摇/光头、交领广袖织金长袍/粗麻亮姜黄僧衣配深褐大袈裟、宽幅织锦腰带与垂带、长裙曳地或绑腿布鞋，天然粗麻与手工提花暗纹垂坠真实]。
布光与质感：均匀清晰的三维角色定妆布光，暖中性主光充分呈现服饰褶皱、刺绣纹路与皮肤写实微材质，轻微35mm复古胶片细颗粒与温润色彩质感，画面干净纯净，无多余景物。

【独立负面提示词】
普通真人实拍演员，现代日常服装，灰扑扑破旧短袄，三视图角度重复全变正面，多手多脚，裁切脚部，分割粗黑框线，文字，标尺，水印。
```

### 3. 妖化 / 破相双形态变体（基于图 A 垫图直改）

> **铁律**：先锁定图 A 常态怪诞特写，再用图生图/垫图直改，只异变五官纹理与指甲，华丽服化与原始 3D 头骨结构纹丝不动。

```text
【正向提示词】
基于参考图生成同一风格化三维怪诞CG角色的妖化/破相变体半身特写，16:9横版，保持与参考图完全一致的纯净深墨青灰背景、夸张3D雕塑头骨轮廓、细长脖颈、高耸发髻与氧化暗金红珠步摇、高饱和复古华丽服饰领口完全不变。
面部与手部诡谲特效级异变：[精准刻画单一或组合异变：如双颊骤然深陷并浮现干枯龟裂般的暗青皱纹，眼眶深陷泛暗青红血丝、微红吊梢眼中瞳孔缩小散发痴狂妖光，苍白瘦削嘴角向两侧诡异裂扬露出森白微尖细齿；抬至胸前的一双枯瘦纤细手指长出修长漆黑尖甲]。
材质与胶片质感：保持写实级皮肤纹理、眼底湿润反光与35mm复古电影胶片柔和光晕、细腻颗粒，华美红衣金钗与惊悚诡谲妖容形成强烈视觉反差。

【独立负面提示词】
改变发型与服装，更换人物身份，普通现代恐怖片烂脸血浆，涂满黑泥的脏脸，文字，水印。
```

### 4. 风格迁移：手里只有真人照 / 风格参考图怎么办（v4.0 新增，最易翻车的一步）

手里已经有真人照片（自拍、演员照、AI 生成的人物图），想转成 3D 怪诞戏曲雕塑风——这是最常见的起点，也是**最容易做出「贴图脸」的一步**。

**三条硬规则**

1. **绝不写「严格保持图 1 五官一模一样」。** 模型会不敢动面部质感，结果是「真人脸糊在 3D 身体上」，一眼假。
2. **正确写法**：保留图 1 的**身份辨识度与基本五官轮廓、发型、脸型比例**，明确要求图 2 的**妆容画法、骨相光影、皮肤纹理、眼神神态**一并重塑迁移。
3. **背景不用纯白，且背景色跟着风格图走。** 视频模型会连参考图的**影调、颗粒、柔焦、布光**一起读；纯白底平光定妆照放进有氛围的场景，人物会又硬又亮、融不进去。用复古灰蓝 / 暗暖褐 / 深灰绿这类低饱和幕布。

```text
【正向提示词 · 图1 真人底 + 图2 风格 → 3D 怪诞定妆】
以【图1】人物为身份锚点，保留其核心身份辨识度、基本五官轮廓、脸型比例与发型方向，重塑为一位风格化三维怪诞戏曲雕塑CG角色的电影定妆半身肖像，16:9横版构图。
骨相重塑：将【图1】的面部几何向风格化 3D 木偶雕塑方向夸张化——[按 style-bible 对应类型择一写：极度纤细修长的天鹅颈与倒三角尖下巴、宽大眼窝配细长上挑吊梢眼 / 或瘦窄拉长倒梯形马脸配高耸折角剑眉]，眼窝、颧骨与下巴的起伏按雕塑体块重新推敲。
质感迁移（关键）：完整提取并迁移【图2】的整体画风、色彩影调、胶片颗粒与布光氛围；面部细节必须跟着【图2】的风格一并重塑——眉眼的妆容画法、唇部质感、面部骨相明暗、皮肤纹理与细微瑕疵、眼神神态质感，全部融入【图2】的年代氛围与镜头质感，不机械照搬【图1】原有的平滑面容。
材质与服化：皮肤呈现写实级毛孔、次表面通透感与眼底湿润反光；服装为[浓郁华丽复古唐宋/戏曲古装层写]，天然粗麻与手工提花暗纹垂坠真实。
背景：[与【图2】影调协调的低饱和幕布：复古灰蓝 / 暗暖褐 / 深灰绿]，无强光高光块。
布光：[按目标色板写主光方向与冷暖对冲]，90年代35mm胶片柔和光晕与细腻颗粒。

【独立负面提示词】
纯白背景，证件照平光，贴图感，真人脸僵硬嵌合，改变人物身份，现代服装，文字，水印。
```

> **顺序建议**：先做图 A 主定妆大特写（锁脸），确认神态对了再做图 B 三视图。脸错了后面全白做。

---

## 二、人物资产提示词（轨 2 · Midjourney v8.2 英文双语直出轨）

> **触发条件**：用户明确要求用 Midjourney / MJ / 带 P 值（`--profile`）出《丑狐》风格资产时，走本轨！MJ 对 `stylized 3D caricature / grotesque Chinese opera puppet` 理解极强，出图稳定性极高。每次输出 **英文直投块 ＋ 对应中文对照 ＋ 完整参数尾串**（用户提供自定义 `--profile` 码时替换附于尾部；未提供时默认 `--v 8.2` 净版或推荐询问是否挂风格码）。

```text
【Midjourney · 图A 主定妆特写模板】
Stylized 3D caricature character design portrait of a [character archetype, e.g., eerie Chinese folklore fox spirit woman / eccentric gaunt Buddhist monk], grotesque Chinese opera puppet sculptural proportions combined with hyper-detailed photorealistic skin pores and woven fabric micro-textures. [Exaggerated anatomy: e.g., abnormally elongated slender neck, razor-sharp inverted-triangle chin, high sculpted cheekbones, wide recessed eye sockets with narrow upturned crimson-rimmed fox eyes, small vivid red cherry lips with a distinct black mole under the lower lip / OR extremely narrow elongated horse-face, towering sharp angled thick black eyebrows, narrow cold eyes, large protruding ears, skinny neck]. Calm, restrained, enigmatic theatrical expression with gently closed lips, chest-up close-up centered on a seamless dark slate-teal background. Wearing ornate vintage Tang-Song Chinese opera costume: [costume details, e.g., towering black double buns adorned with oxidized antique gold floral hairpins and long red-bead tassel buyao, saturated cinnabar-red brocade wide-sleeve robe with subtle woven gold motifs / OR coarse-woven vivid mustard-yellow linen monk robe draped with dark brown striped kasaya and oversized aged wooden prayer beads]. Warm amber directional key light sculpting exaggerated facial planes, subtle deep emerald-teal rim light on the shadow side, 1990s Hong Kong 35mm film aesthetic, soft halation bloom, fine natural film grain --ar 16:9 --v 8.2

【Midjourney · 图B 全身三视图模板】
Stylized 3D caricature character turnaround sheet, three full-body standing views arranged evenly side by side from left to right: front view, side profile view, and back view, strict head-to-toe horizontal baseline alignment, consistent exaggerated grotesque Chinese opera sculptural proportions and [slender elongated / gaunt] silhouette across all three views. [Character summary + complete ornate vintage costume from headdress down to traditional footwear, natural coarse linen and embroidered brocade drape]. Clean seamless dark blue-gray studio backdrop, even three-point sculptural lighting showing realistic fabric weave and subtle skin texture, 1990s Hong Kong 35mm film color palette, soft subtle grain, no text, no grid lines --ar 16:9 --v 8.2
```

---

## 三、场景空镜资产图：16:9 原片 7:3 暖冷胶片空镜（删掉影棚词与夜店红绿灯）

> **核心纠偏**：
> 1. 严禁写“影棚搭景、舞台置景”（会诱发模型画出摄影棚边角和假道具）；改写成**沉浸式真实古建/妖洞/雪原实景**；
> 2. 严禁死板套“左绿右红霓虹灯”；严格按 `style-bible.md` 第二节从 **4 套原片 7:3 色板**中按剧情择一落地！

```text
【正向提示词 · 场景空镜（中文即梦版）】
中国90年代香港志怪电影实拍空镜，16:9电影宽银幕构图，纯粹空镜场景中无任何人物。
真实古风志怪空间与三层纵深：[具体场景名]，近景放置略带浅景深虚化的做旧实景元素（如[斑驳青铜三足鼎、融蜡堆积的古旧红烛台、覆雪枯黄芦苇丛、带青苔的石阶水缸]），中景展现层次丰富的核心空间架构（如[幽深潮湿的岩窟石壁与古旧木案、覆灰铜钟、悬垂泛黄旧绸幡 / 斑驳朱红大漆木门配氧化铜狮门环与深邃寺庙竹林长廊 / 苍茫厚雪覆盖的荒山蜿蜒古石阶]），远景自然延展至深沉墨黑夜幕、幽暗洞壁深处或苍茫云雾山影，全场景材质粗粝做旧、富有岁月沧桑感。
原片7:3暖冷光影与烟雾：[从style-bible四套色板严格择一，例如色板A：画面以摇曳红烛与火盆投射出的70%浓郁暖琥珀橙金光为主导，通透温暖地照亮木案器物与近中景石壁纹理；仅在洞口深处与背景角落弥漫30%幽暗深翡翠青绿色冷烟雾光作为冷暖层次衬底，烟雾轻盈贴地飘渺缭绕]。
35mm胶片光学质感：90年代香港35mm复古电影胶片成像，烛火与雾气高光边缘呈现浓郁温润的柔和光晕晕染（Halation），自然细腻的电影胶片颗粒感，色彩醇厚浓郁、明暗通透不发灰。

【独立负面提示词】
人物，人影，现代建筑，摄影棚灯光架，假布景板，廉价赛博霓虹红绿灯，灰暗死黑欠曝画面，现代锐利数码感，文字，水印。
```

*(MJ 英文版同步对应：`1990s Hong Kong Chinese supernatural fantasy cinema establishing shot, empty environment with no people, [three-layer weathered ancient set details], 70% rich warm amber candlelight / golden dusk haze lighting balanced with 30% deep muted emerald-teal mist glowing softly in background shadows, drifting low-lying incense smoke and mist, 35mm vintage film photography, rich warm halation bloom on highlights, authentic fine film grain, atmospheric depth --ar 16:9 --v 8.2`)*

---

## 四、道具资产图（16:9 单幅防双件）与高能情绪首帧图

### 1. 做旧单幅道具图（防视频 AI 误判成双件）
```text
【正向提示词】
国风志怪电影道具高精度三维写实渲染设定图，16:9横版，纯净深墨青灰无缝背景，画面正中仅摆放一件完整独立的[道具名]，采用斜侧面45度轻俯视完整视角，四周留白均匀。
形制与岁月做旧质感：精细呈现[道具具体尺寸比例、材质结构与岁月氧化痕迹：如氧化泛青绿铜锈、边缘微崩且镜面泛幽微古铜光泽的圆柄雕花青铜照妖镜 / 红纸朱砂封口的粗陶老酒坛与油纸包 / 岁月包浆泛暗红的古旧铜环木锡杖]。
布光与胶片感：侧前方一束浓郁暖琥珀烛光打亮器物金属边缘与立体做旧肌理，背侧暗缘带微弱冷青轮廓光，高光带极柔和胶片光晕与轻微35mm颗粒感，主体孤立完整。

【独立负面提示词】
两件道具，重复多件，多视图拼图，人物手部入画，杂乱桌面背景，现代光滑塑料感，文字，水印。
```

### 2. 高能情绪首帧图（开篇 3 秒钩子专用）
```text
【正向提示词】
风格化三维怪诞国风志怪CG电影剧照定格，16:9宽银幕构图，极浅景深与浓郁90年代香港35mm胶片质感。
角色与高张力瞬间：严格延续参考角色的3D夸张怪诞戏曲雕塑骨相、拉长细颈与华丽复古古装（[服饰与发饰名]），呈现[具体戏剧瞬间：如红衣奇女匍匐扑倒在厚重颗粒白雪上，枯瘦沾雪十指死死抠紧雪地，数缕湿润黑发凌乱贴过苍白尖削脸颊，微微抬头以极细长红晕吊梢眼斜睨前方，眼中噙满莹润泪光却嘴角挑起一丝诡异痴狂的微弧]。
原片7:3暖冷氛围光：[按对应色板写清，如炽烈暖琥珀逆光穿透漫天飘雪在雪面与红衣广袖边缘激起浓郁胶片柔焦光晕，背景深暗处沉入幽冷青蓝雪雾形成高反差冷暖对冲]，真实写实皮肤毛孔与织物粗糙纹理，浓郁复古电影色调与细腻35mm胶片颗粒。

【独立负面提示词】
普通写实真人演员，灰暗破旧棉袄，廉价赛博红绿霓虹，画面灰暗糊脸，硬字幕，文字，水印。
```

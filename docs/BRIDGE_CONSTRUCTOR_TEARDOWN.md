# Bridge Constructor (Free 5.2) — полный разбор механик, баланса и левел-дизайна

> Референс для **Bridge Mad**. Всё ниже снято с реального билда, а не с чужих статей:
> APK `com.headupgames.bridgeconstructorfreeversion`, versionCode 502138, Unity 5.3.6f1, Mono.
> Код — из `Assembly-CSharp.dll` (ILSpy), константы — из сериализованных сцен (значения в сцене
> переопределяют дефолты класса, поэтому доверять надо сцене), тексты — из `English.txt`,
> таблица уровней — из TextAsset `Level_Info_Table`.
>
> Сырьё: `..\..\BridgeConstructor_out\`.
> `unity_data\level9..16` — 8 сцен региона 0, `dump_by_scene\level9..16` — их дампы,
> `unity_assets\text\Level_Info_Table.txt` — все 109 строк уровней.

**Ключевые числа одной таблицей**

| Что | Значение |
|---|---|
| Цена: дерево / сталь / трос / бетон | 100 / 400 / 100 / 1000 за метр |
| Узел (joint) | 200 |
| Макс. длина: дерево / сталь / трос / бетон | 4.49 / 6.49 / 99 / 20 м |
| Прочность (BreakForce) | 80 / 160 / 150 / — |
| Лимит элементов | 256 |
| Бюджет 1-го уровня | 5 000 при минимальном решении 3 640 (1.37×) |
| Очки | `0.5·(1500+0.1·budget) + 0.7·(budget−cost)`, округление до 50 |
| Машины (масса) | легковая 5, грузовик 15, танк 65 |
| Уровней в базовой игре | 40 (5 регионов × 8) |

---

## 1. Общая картина

**Жанр:** пошаговая физическая головоломка «построй мост → проверь машиной».
**Ядро:** игрок рисует балки между узлами, тратит бюджет, жмёт ▶, смотрит, как мост ломается, правит.

**Объём контента:**

| Мир | Регионы | Уровней |
|---|---|---|
| Базовая игра (Camatuga) | 0–4 (Westlands, Central Mainland, The Ridge, Eastern Mainland, Tamassee) | 5 × 8 = 40 |
| DLC1 Slope Mania | 5–7 | 24 |
| Winterworld | 8 | 8 |
| Easterworld | 9 | 5 |
| DLC2 Trains | 10–12 | 18 |
| Halloweenworld | 13 | 5 |
| **Итого** | **14 регионов** | **100** |

Глобальный индекс уровня: `global = region * 8 + level` (жёстко зашито в `RegionLoader.GetGlobalLevelIndex`).
Бесплатная версия — только регион 0 (8 уровней). После его прохождения открывается грузовик
(`LC_Info_Game_Finished`: «The tank truck is now available!»), это же и есть крючок на покупку полной версии.

**Ключевая цифра:** 40 уровней базовой игры при бюджете 5 000–30 000 и длине 20–140 м.
Один и тот же движок, разная задача: меняются длина пролёта, бюджет и набор материалов.

---

## 2. Ядро геймплея

### 2.1 Петля

```
BUILD ──▶ SIMULATE ──▶ (мост выдержал?) ──▶ SCORE ──▶ Next / Retry
  ▲           │
  └── EDIT ◀──┘   (мост сложился, но конструкция сохраняется)
```

Состояния в `Ingame`: `Build`, `Edit`, `Simulate`, `Score`, `Save`, `Load`, `Tutorial`.
Переход `Simulate → Edit` бесплатный и мгновенный: построенный мост не теряется, симуляция просто
перезапускается. Это важнейшее решение — из него растёт весь «ещё одна попытка».

### 2.2 Что делает игрок

1. Тянет от узла к узлу → создаётся балка выбранного материала.
2. Узлы ставятся только в узлах сетки **1 м** (есть отдельный режим **мелкой сетки** для точной
   подгонки — `LC_Message_FineGrid`: «You can make the construction grid more detailed to build
   more precisely»); балка может быть любой длины до `MaxLength` материала.
3. Балка валидна, если: длина ≥ 1 м, длина ≤ max, обе точки внутри зоны стройки, не дубликат,
   хватает бюджета, для бетона — старт от «заземлённой» точки.
4. **Направление:** концы балки нормализуются «слева-направо» при создании (кроме бетона —
   у него направление важно, потому что колонна состоит из `Lower`/`Upper` частей и стоит от
   земли вверх). Это нужно, чтобы балка хранилась однозначно и не дублировалась reversed-копией.
5. Удаление: двойной тап по балке или кнопка Undo.
6. Перетаскивание узла (кроме бетонных): точка едет по сетке, все балки пересчитываются.

### 2.3 Правила-ограничители (красный цвет при нарушении)

- превышена максимальная длина элемента;
- превышен бюджет;
- точка вне зоны строительства;
- дубликат балки;
- бетонная опора не от заземлённой точки.

Красный показывается **до** подтверждения, в процессе драга — игрок учится на превью, а не на ошибке.

---

## 3. Физика и симуляция

### 3.1 Модель

- Мост = узлы (масса) + балки (пружины с пределом).
- `Physics.gravity = (0, -Gravity)`, в сцене `Gravity = 1` (единица «g моста», не 9.8).
- Сила в балке: `F = SpringForce * sign(Δ) * sqrt(|Δ|/len) * 0.1` — **корень**, а не линейная пружина.
  Это важно: жёсткость падает с ростом деформации, поэтому обрушение выглядит «вязким», а не мгновенным.
- Сглаживание: `LinkForceSmoothFactor = 3` (сила), `20` (цвет). Цвет не мигает на каждом кадре.
- Ограничители скорости: `MaxPhysicsVelocity = 5`, `MaxPhysicsVelocityAngular = 10` — защита от взрыва симуляции.
- `MinDeltaLength = 0.001`, `LINK_LENGTH_EPSILON = 0.01`.

### 3.2 Материалы как физические тела

| Параметр (сцена) | Дерево | Сталь | Трос | Бетон |
|---|---|---|---|---|
| `SpringForce` | 5000 | 5000 | 5000 | — (жёсткая опора) |
| `BreakForce` | 80 | 160 | 150 | не ломается |
| `Mass` за элемент | 1.0 | 2.5 | 0.5 | 0 |
| `MaxLength` | 4.49 м | 6.49 м | 99 м | 20 м |
| Растяжение | да | да | **да** | нет |
| Сжатие | да | да | **нет** (провисает) | **да** |
| Крепление | любой узел | любой узел | любой узел | только заземлённый узел |

Смысл асимметрии:
- **Дерево** — универсал, дешёвый, короткий.
- **Сталь** — ×2 прочности за ×4 цены, но длиннее (6.49 м) → точечное усиление.
- **Трос** — единственный, кто тянет на 99 м; заставить его работать на сжатие физически невозможно.
- **Бетон** — неразрушимая опора, но узлы на нём нельзя двигать (`Concrete_NoAdjust`) и строится только от жёлтого анкера.

### 3.3 Стресс

`stressColorMin` = зелёный (0,1,0) → `stressColorMax` = красный (1,0,0), альфа 0.5.
Показывается поверх балок в симуляции, переключается кнопкой «Show Stress» (`LC_Level_Show_Stress`).

Это одновременно:
- **обучение** — видно, где конструкция «болит», без цифр;
- **диагностика** — после обрушения видно, какая балка была красной;
- **драматургия** — мост краснеет перед тем, как сложиться.

---

## 4. Экономика строительства

### 4.1 Цены (значения из сцены `Region0Level0`)

```
CostsPerJoint   = 200                     ← за каждый узел
Wood_Costs      = 100 /м   Wood_MaxLength  = 4.49
Steel_Costs     = 400 /м   Steel_MaxLength = 6.49
Cable_Costs     = 100 /м   Cable_MaxLength = 99
Concrete_Costs  = 1000 /м  Concrete_MaxLength = 20
MaximumAllowedLinks = 256
```

Стоимость постройки: `Σ(цена_материала × длина_балки) + 200 × число_узлов`.

### 4.2 Почему такие числа работают

- **Узел 200 при балке 4 м за 400.** Раздробить одну балку на две = +200 за узел. Оптимум всегда
  «мало узлов, длинные элементы» — а это ровно та форма, которую в реальности называют фермой.
- **Трос 100/м на 99 м.** Длинный пролёт тросом стоит 100/м против 400/м сталью. Но трос не держит
  сжатие → игрок обязан добавить жёсткий пояс. Так возникает треугольник — сам, без туториала.
- **Бетон 1000/м.** Опора через реку стоит как 10 м дерева. Каждая опора — осознанное решение.
  И «жёлтый анкер» ограничивает, где её вообще можно поставить.
- **Лимит 256 элементов.** Технический, но заодно убивает стратегию «залить всё деревом».

### 4.3 Бюджет уровня

Бюджет задаётся в `LevelController.MoneyTotalAvailable` (и `...ForJuggernaut` для тяжёлого прохода).
Для тяжёлой машины бюджет обычно **больше** — потому что прочность требует больше материала.
Нумерация ниже — 0-based (как в коде: `region-level`), в игре показывается «Level 1…8».

| Уровень | Бюджет | Для танка |
|---|---|---|
| 0-0 | 5 000 | 5 000 |
| 0-1 | 6 500 | 8 000 |
| 0-2 | 6 500 | 9 000 |
| 0-3 | 7 000 | 10 000 |
| 0-4 | 27 000 | 28 000 |
| 0-5 | 19 000 | 19 000 |
| 0-6 | 17 000 | 21 000 |
| 0-7 | 10 000 | 23 000 |

Правило баланса: **бюджет ≈ 1.35–1.9 × стоимости эталонного решения**, причём коэффициент
растёт по кампании: обучающие уровни ~1.35–1.45, средние ~1.5–1.7, сложные ~1.7–1.9.
Меньше — уровень превращается в угадайку, больше — не заставляет оптимизировать.

Проверка на 0-0: эталон (из ачивки) — 7 балок, 26.4 м дерева = 2 642 + 5 узлов × 200 = 3 642.
Бюджет 5 000 → коэффициент 1.37, запас 37%. Игрок с первого раза строит «как получится»
примерно за 4 500–5 000, то есть проходит, но видит, что запас был. Ровно то, что нужно
на обучающем уровне.

---

## 5. Уровень как структура данных

### 5.1 Что лежит в сцене

```
LevelTop / LevelBottom              границы кадра
ConstructionPlane                   плоскость, на которую проецируется палец
_Joints                             узлы сетки (1 м)
Joint_Grounded                      заземлённые точки (белые анкеры)
Joint_Grounded (жёлтые)             точки под бетонные опоры
_Chekpoints                         чекпоинты симуляции (машина стартует заново)
Vehicle Start Position / Vehicle Goal
GhostBridgeR{region}L{level}        эталонный «мост-призрак» для подсказки
LevelController                     параметры уровня
BridgeController                    экономика и физика (переопределяет дефолты!)
Track / Guardrail / Decor           окружение
```

Темы окружения чередуются: `Beach_terrain_*`, `Hills_terrain_*`, `Water_*`, `Sky_*`
(в регионе 0: уровни 1, 6, 7, 8 — пляж; 2–5 — холмы).

### 5.2 `LevelController` — поля

| Поле | Тип | Смысл |
|---|---|---|
| `MoneyTotalAvailable` | int | бюджет |
| `MoneyTotalAvailableForJuggernaut` | int | бюджет для прохода тяжёлой машиной |
| `isWoodAvailable` | bool | дерево разрешено |
| `isSteelAvailable` | bool | сталь разрешена |
| `isConcreteAvailable` | bool | бетон разрешён |
| `isCableAvailable` | bool | трос разрешён |
| `autoSetCameraRegion` | bool | автокадр по содержимому |
| `CameraRegion` | Rect | ручной кадр, если автокадр выключен |
| `isCrazyLevel` | bool | флаг «безумного» уровня (UI/ачивки) |

**Важно:** `is*Available` — это не «что открыто игроку», а «что разрешено на этом уровне».
Материал можно отобрать, даже если он давно открыт.

### 5.3 `BridgeController` — что переопределяется в каждой сцене

Все цены, длины, прочности, `CostsPerJoint`, лимит элементов, `Gravity`, `Score_*`.
То есть **баланс можно править уровнем**, а не только глобально. Для тюнинга это очень удобно:
один и тот же материал может быть дешевле на обучающем уровне.

---

## 6. Левел-дизайн

### 6.1 Таблица всех 40 уровней базовой игры

`Len` — длина уровня в метрах (показывается игроку в карточке региона).
`W S C L` — wood, steel, concrete, cable. Бюджеты известны только для региона 0 (сцены есть только там).

**Регион 0 — Westlands** (обучение, 8 уровней)

| # | Len | Материалы | Бюджет | Роль |
|---|---|---|---|---|
| 0-0 | 20 | W | 5 000 | первый мост, 8-метровый разрыв, эталон 7 элементов |
| 0-1 | 30 | W | 6 500 | редактирование, перетаскивание узлов |
| 0-2 | 50 | W | 6 500 | длинный пролёт только деревом → ферма |
| 0-3 | 40 | W | 7 000 | тот же бюджет, сложнее рельеф |
| 0-4 | 60 | W C | 27 000 | вводится бетон (дорого, неразрушимо, от анкера) |
| 0-5 | 40 | W C L | 19 000 | вводится трос (только растяжение) |
| 0-6 | 45 | W L | 17 000 | закрепление троса |
| 0-7 | 40 | W | 10 000 | **экзамен**: бетон и трос отобраны |

**Регион 1 — Central Mainland**

| # | Len | Мат | # | Len | Мат |
|---|---|---|---|---|---|
| 1-0 | 60 | W | 1-4 | 70 | W S L |
| 1-1 | 50 | W C L | 1-5 | 50 | W S |
| 1-2 | 60 | W S | 1-6 | 80 | W S L |
| 1-3 | 80 | W C L | 1-7 | 50 | W L |

**Регион 2 — The Ridge**

| # | Len | Мат | # | Len | Мат |
|---|---|---|---|---|---|
| 2-0 | 80 | W | 2-4 | 120 | W S L |
| 2-1 | 60 | W | 2-5 | 70 | W C |
| 2-2 | 80 | W S L | 2-6 | 80 | W S C L |
| 2-3 | 60 | W S L | 2-7 | 100 | W S |

**Регион 3 — Eastern Mainland**

| # | Len | Мат | # | Len | Мат |
|---|---|---|---|---|---|
| 3-0 | 30 | W | 3-4 | 70 | W S L |
| 3-1 | 70 | W S | 3-5 | 120 | W S C L |
| 3-2 | 80 | W S L | 3-6 | 80 | W |
| 3-3 | 120 | W S L | 3-7 | 60 | W S |

**Регион 4 — Tamassee**

| # | Len | Мат | # | Len | Мат |
|---|---|---|---|---|---|
| 4-0 | 100 | W C L | 4-4 | 60 | W L |
| 4-1 | 80 | W S | 4-5 | 70 | W C |
| 4-2 | 70 | W S | 4-6 | 100 | W S |
| 4-3 | 80 | W S | 4-7 | 60 | W |

DLC-миры (для полноты картины): Winter 8 ур. (80–100 м, WSL), Easter 5 ур. (80–90 м),
Trains 3 региона × 6 ур. (40–140 м, включая `W C` и `W C L`), Halloween 5 ур.

### 6.2 Как устроена кривая сложности

1. **Длина растёт, материалы беднеют.** 20 м → 140 м, но на многих уровнях остаётся только дерево.
2. **Новый материал = скачок бюджета, потом падение.** 0-4: 27 000 (бетон), 0-7: 10 000 (только дерево).
3. **Финалы регионов — «экзамен»**: 3-0 (30 м, только дерево) и 3-6 (80 м, только дерево) после
   уровней со сталью и тросом. Это дешёвый способ проверить навык без нового контента.
4. **Внутри региона бюджет не монотонен** — важнее форма уровня, чем номер.

### 6.3 Приёмы, которые стоят копирования

| Приём | Зачем |
|---|---|
| Длина уровня как регулятор | Контент переиспользуется, ощущение роста есть |
| Отбор материалов на финале | Проверка навыка без нового контента |
| Дорогой материал = скачок бюджета | Уровень остаётся проходимым, но требует новой тактики |
| Чередование тем окружения | Визуальное разнообразие почти бесплатно |
| Эталонный мост в сцене (`GhostBridgeR0L0`) | Подсказка и «правильный ответ» для проверки баланса |

### 6.4 Эталонное решение уровня 0-0 (из ачивки)

Игра считает «правильным» мост из **7 элементов**:

```
дорога: (-4,0)-(0,0), (0,0)-(4,0)
низ:    (-4,0)-(-2,3), (-2,3)-(0,0), (0,0)-(2,3), (2,3)-(4,0)
верх:   (-2,3)-(2,3)
```

То есть симметричная ферма с двумя пиками. Разрыв 8 м, уровень 20 м (остальное — подъезды).
Ачивка «FirstLevelNotBuiltForRequirements» выдаётся, если построить **не так** — игра знает эталон
и поощряет отклонение. Хороший трюк: эталон используется и как подсказка, и как ловушка.

### 6.5 Структура сцен региона 0 (что реально лежит в файлах)

| Уровень | Тема | Заземлённых точек | Мост-призрак |
|---|---|---|---|
| 0-0 | Beach | 2 | `GhostBridgeR0L0` |
| 0-1 | Hills | 2 | `GhostBridgeR0L1` |
| 0-2 | Hills | 4 | — |
| 0-3 | Hills | 3 | — |
| 0-4 | Hills | 2 | — |
| 0-5 | Beach | 2 | — |
| 0-6 | Beach | 4 | — |
| 0-7 | Beach | 2 | — |

Читается как осознанный дизайн:
- **0-2 и 0-6 — по 4 анкера**, то есть есть промежуточные опоры → задача про ферму, а не про переправу.
- **Мост-призрак есть только на первых двух уровнях** — там, где игрок ещё учится; дальше подсказку
  надо покупать.
- Темы чередуются блоками (Hills 4 уровня, потом Beach 4) — окружение меняется редко, чтобы не
  отвлекать от задачи.

Важная деталь масштаба: **«длина уровня» в таблице — это вся дорога, а не разрыв.** На 0-0 длина 20 м,
а сам разрыв — 8 м (по координатам эталона: от −4 до +4). Остальное — подъезды. Поэтому «20 м»
не пугает игрока, хотя строить надо 8.

### 6.6 Чекпоинты и «безумные» уровни

- `_Chekpoints` — на уровнях с чекпоинтами машина должна проехать через все; иначе
  `LC_Message_Checkpoint_Missed` («You haven't passed through all of the checkpoints!»).
  В DLC-мирах чекпоинты превращаются в собираемые предметы (звёзды/яйца/черепа).
- `isCrazyLevel` — уровень с предупреждением `LC_Message_CrazyLevel`
  («Warning, Crazy Bridge! Be creative and find an unconventional solution!»).
  Это способ выдать уровень, который **не обязан** решаться «правильной» фермой.
- `LC_Message_BuildLimitReached` — при достижении лимита 256 элементов.

---

## 7. Онбординг

### 7.1 Механика

`TutorialButtonHandler` — очередь карточек. Поля карточки:

| Поле | Смысл |
|---|---|
| `text` | ключ локализации |
| `localize` | локализовать или показать как есть |
| `elementsToHighlight` | что подсветить |
| `highlightPrefabs` | префабы «свечения» вокруг элементов |
| `foldoutAction` | свернуть/развернуть панель |
| `enableUndoButton` | включить Undo на этом шаге |
| `disableForDesktopVersion` | скрыть на десктопе |
| `customActionId` | вместо текста — интерактивный шаг |

Показ: затемнение + карточка + свечение вокруг нужных кнопок. Закрытие — кнопка OK.
Если `customActionId != null`, карточка не показывается: запускается действие, а сообщение
появится только после события.

**Единственный интерактивный шаг** — `BuildTutorial`:
- включает мигающий «палец» у первого анкера;
- ждёт `BridgeController.LinkAdded` (первая построенная балка);
- по событию — гасит палец и переходит к следующей карточке.

То есть игра не объясняет «потяни от точки к точке», а ждёт, пока игрок потянет, и только
потом продолжает. Это лучший приём во всём онбординге.

### 7.2 Полный список текстов

**Первый уровень**

| Ключ | Текст |
|---|---|
| `LC_Tutorial_01a` | Construct a bridge between the two ends of the street using the materials on hand. Keep an eye on your budget! |
| `LC_Tutorial_01b` | Starting from a white anchor point, you can draw construction elements on the construction plane with your finger. Use the Undo button or double tap on an element to remove it. |
| `LC_Tutorial_01c` | Every bridge needs to be tested in simulation mode (Play Button). If cars can cross the bridge then you have passed the test. Trucks get you an extra bonus! |
| `LC_Tutorial_01d` | Slide your finger from the left or right border inwards to access the fold-out menu. |

**Второй уровень (редактирование)**

| Ключ | Текст |
|---|---|
| `LC_Tutorial_02a` | You can also change bridges you've built! |
| `LC_Tutorial_02b` | Hold your finger on a white joint until the blue arrows light up. You can then drag the joint to a new position. |
| `LC_Tutorial_02c` | Note: If components turn red when moving them, you are breaking one of the construction rules: |
| `LC_Tutorial_02d` | - Maximum length of a component exceeded / - Budget exceeded |
| `LC_Tutorial_02e` | Now move the existing components so that they fit on the lines and build the missing pieces. |
| `LC_Tutorial_02` | Some levels offer additional anchor points for your constructions. |

**Карточки материалов (появляются ровно при открытии)**

| Ключ | Текст |
|---|---|
| `LC_Tutorial_Cable` | New material: Cable! Cables can be spanned over long distances and they can carry more tensile load than wood. However, they cannot withstand a compressive load. |
| `LC_Tutorial_Steel` | New material: Steel! Offering a higher stability and longer individual pieces, steel is more expensive than wood. |
| `LC_Tutorial_Concrete` | New material: Concrete! Concrete is indestructible but it has its price. Concrete pillars can only be constructed from yellow anchor points. |
| `LC_Tutorial_Concrete_NoAdjust` | Note: Joints on concrete pillars cannot be moved! |

**Напоминания**

| Ключ | Текст |
|---|---|
| `LC_Tutorial_RemindDoubleTap` | Don't forget: You can remove elements by double tapping. |
| `LC_Tutorial_Triangles` | Hint: Triangles are very stable! |

**Информационные (не туториал, но часть кривой)**

| Ключ | Когда |
|---|---|
| `LC_Info_Game_Start` | старт игры: легенда про землетрясение в Camatuga |
| `LC_Info_Game_Finished` | регион 0 пройден: «The tank truck is now available!» |
| `LC_Info_Game_Finished_Complete` | вся игра пройдена |
| `LC_Score_Applaud_Cars` | «Well done!» после легковой |
| `LC_Score_Applaud_Trucks` | «Excellent!» после грузовика |
| `LC_Score_Applaud_Juggernaut` | «Fantastic!» после танка |
| `LC_Score_New_Highscore` | новый рекорд |

### 7.3 Контекстные сообщения (`LC_Message_*`)

Вторая, отдельная от туториала система: **сообщения, которые приходят по событию или при
первом столкновении с фичей**. Не карточки с подсветкой, а обычные модалки «понятно».

| Ключ | Текст | Когда |
|---|---|---|
| `LC_Message_FineGrid` | You can make the construction grid more detailed to build more precisely. | первое нажатие кнопки мелкой сетки |
| `LC_Message_Juggernaut` | New challenge: The tank truck! | открылся танк |
| `LC_Message_Juggernaut_ExtraBudget` | You'll get an extra budget of **$X** for that | вместе с танком, с подстановкой суммы |
| `LC_Message_JuggerUnlockCamatuga` | The main traffic routes on Camatuga must be passable for cars to unlock the tank truck. | попытка понять, почему танк закрыт |
| `LC_Message_JuggerUnlockTruck` | A bridge should be able to take trucks if it's going to be tested with tank trucks! | |
| `LC_Message_Slope` | You have to build sloping roads to reach your destination in SlopeMania. | DLC1 |
| `LC_Message_Checkpoints` | Your vehicles will have to pass through checkpoints on some bridges. | первая сцена с чекпоинтами |
| `LC_Message_Checkpoint_Missed` | You haven't passed through all of the checkpoints! | провал по чекпоинту |
| `LC_Message_CrazyLevel` | Warning, Crazy Bridge! Be creative and find an unconventional solution! | уровень с `isCrazyLevel` |
| `LC_Message_BuildLimitReached` | You have reached the maximum number of construction elements! | лимит 256 |
| `LC_Message_FreeBuildModeUnlocked` | The budget and material limits have been removed for this level. | покупка free build |
| `LC_Message_FreeBuildModeUnlockedGame` | …removed for all the levels in the game. | глобальный free build |
| `LC_Message_Hints` | Get tips for possible solutions for the bridge in several stages. The last tip will show the completed bridge. | первая подсказка |
| `LC_Unlock_Hint` | Unlock this hint for **{coins}** coin(s)? | покупка подсказки |
| `LC_Unlock_Hint_Solution` | This hint shows a complete solution. Unlock for **{coins}** coin(s)? | последняя, полная подсказка |
| `LC_Message_NoInternetConnection` | No internet connection available. Please check your connection. | |
| `LC_Message_Seasons_TutorialFirst` | Tip: If you're new here, I recommend you starting in Camatuga… | первый вход в сезонный мир |
| `LC_Message_Slopemania_Recommend` | Tip: Do you enjoy building all those sloping roads? Then you're sure to love the Slopemania add-on… | кросс-промо DLC |

Приём: **сообщение приходит ровно в момент, когда фича впервые мешает игроку.** Не в начале игры
списком, а по факту: провалил чекпоинт → узнал, что такое чекпоинт.

### 7.4 Платформенные варианты текста

Один и тот же шаг туториала имеет три версии текста, и игра выбирает нужную:

| Шаг | Touch | Desktop | Console |
|---|---|---|---|
| `01b` | «…draw with your finger» | «Set elements with your left mouse button. Right-click to release or remove» | «start building from a white anchor point with the [A] button…» |
| `RemindDoubleTap` | «…by double tapping» | «…by right-clicking them» | «…by pressing [X]» |
| `01d` | «Slide your finger from the left or right border…» | — | «The side menu bars can be shown using the [Menu] button» |

Ключи: `LC_Tutorial_*`, `LC_DESKTOP_Tutorial_*`, `LC_CONSOLE_Tutorial_*`.
Для консоли дополнительно есть экран помощи с привязкой кнопок (`LC_CONSOLE_Help_*`).

Вывод: **не пиши «тапни»** — вынеси глагол ввода в отдельный слой локализации по платформе.

### 7.5 Флаги прохождения в профиле

Онбординг хранится не только в сейве уровня, но и в `PersistentProfile`:

```
hasPassedOverviewTutorial       hasPassedHintTutorial        hasPassedFineGridTutorial
hasPassedFineGridTutorial2      hasPassedSlopeTutorial       hasPassedCheckpointTutorial
hasPassedJuggernautTutorial     hasPassedCrazyLevelTutorial  wasDoubleTapReminderTutorialDisplayed
hasPressedHintButton            hasPressedFineGridButton     hasPressedWorldMapMoveButton
```

То есть **каждый обучающий шаг одноразовый и глобальный**, а не per-level. Игрок проходит
туториал один раз за всю игру, на каком бы уровне ни столкнулся с фичей.

### 7.6 Что перенять

1. **Правило в момент введения, а не в справке.** «Трос не держит сжатие» сказано тогда, когда
   трос появился, и следующий уровень это проверяет.
2. **Один интерактивный шаг вместо текста** — там, где нужна моторика.
3. **Напоминание через N уровней** — дешёвая страховка от «забыл, как удалять».
4. **Подсветка конкретных кнопок свечением**, а не общий тёмный оверлей.
5. **Карточка «новый материал» — всегда про физику, а не про цифры.** Не «+50% прочности», а
   «держит растяжение, не держит сжатие» — игрок сам выведет следствие.
6. **Контекстные сообщения по событию** (`LC_Message_*`) — отдельный слой от туториала: не «объясни
   заранее», а «объясни, когда сломалось». У тебя это идеально ложится на провал по чекпоинту,
   на попытку поставить бетон не от анкера, на достижение лимита элементов.
7. **Одноразовость.** Флаг «показано» хранится в профиле, а не в уровне: игрок не получает один
   и тот же туториал на каждом уровне.

---

## 8. Прогрессия и мета

### 8.1 Регионы

`RegionLoader`: 14 регионов, глобальный индекс `region*8 + level`.
Регионы 0–4 — базовая игра, 5–7 — DLC1 (Slope Mania), 8 — Winter, 9 — Easter, 10–12 — Trains, 13 — Halloween.
У каждого мира свой набор машин (`Vehicles`, `winterworldVehicles`, `easterworldVehicles`, `dlc2TrainsVehicles`, `halloweenworldVehicles`).

### 8.2 Машины

| Машина | Масса | Кол-во в заезде | Дистанция между |
|---|---|---|---|
| Легковая | 5 | 2 | 3 |
| Грузовик | 15 | 2 | 6 |
| Тяжёлый (Juggernaut) | 65 | 1 | 0 |

Три прохода = три цели на одном уровне. Легковая прошла — уровень пройден; грузовик и танк дают
**бонусные очки**, а не новый контент.

### 8.3 Формула очков

Из `LevelController` + `BridgeController`:

```
fixed    = 0.5 × (1500 + 0.1 × budget)
variable = 0.7 × (budget − cost)
если строили только разрешёнными материалами: variable += fixed
score    = fixed + max(variable, 0)          → округление до 50

бонус за грузовик:
fixedT   = 0.5 × (1000 + 0.25 × budget)
variableT= 2.0 × (budget − cost)
если original materials: variableT += fixedT
bonusT   = fixedT + max(variableT, 0)

бонус за танк (только если прошёл и грузовик):
fixedJ   = 0.5 × (3000 + 0.75 × budget)
variableJ= 4.0 × (budget − cost)
bonusJ   = fixedJ + max(variableJ, 0) + fixedJ
```

Пример для 1-1 (бюджет 5 000, цена моста 3 640):

```
fixed    = 0.5 × (1500 + 500) = 1000
variable = 0.7 × 1360 = 952 → +fixed = 1952
score    = 1000 + 1952 = 2952 → 2950 очков за легковую
бонус за грузовик: 1125 + (2×1360 + 1125) = 4970
```

**Вывод:** остаток бюджета даёт в 2–4 раза больше очков, чем сам факт прохождения.
Это превращает 40 уровней в 40 оптимизационных задач и бесплатно даёт реиграбельность.
Плюс: если использовать free-build (материалы не из уровня), фиксированная половина не начисляется —
читерский режим есть, но он не ломает лидерборды.

### 8.4 Достижения (полный список из `Achievements.cs`)

**Прогресс по мирам** — по 3 на регион: пройти регион легковой / грузовиком / танком
(5 регионов базовой игры + DLC).

**Очки:**
- 100 000 / 500 000 / 1 000 000 суммарно.

**Стиль игры (самые интересные):**
- пройти уровень, оставив ≥ 3 000 / 10 000 / 15 000 / 20 000 / 25 000 бюджета;
- пройти уровень, но хотя бы один элемент сломался;
- построить весь мост из дерева и пройти грузовиком;
- пройти все уровни грузовиком;
- пройти все опциональные уровни;
- **первый уровень построен «не по правилам»** (проверка на эталон из 7 элементов);
- симулировать пустой уровень;
- симулировать одну и ту же конструкцию 25 раз;
- машина пролетела ≥ 5 клеток по высоте;
- одна машина доехала, другая развалилась;
- опубликовать уровень в соцсети.

Видно системный подход: ачивки поощряют **не прохождение**, а возню с системой
(сломать, сэкономить, извратиться, посмотреть, что будет).

### 8.5 Сохранения

- Автосейв на каждый уровень (`SavegameController.HasAutosave(region, level)`).
- 5 ручных слотов (`LC_Load-Save_Slot01..05`), с превью-скриншотом (`Screenshotter`).
- Формат — `BridgeSerializer` + `BridgeConstructorSerializer.dll` (protobuf-модель `BridgeBuilderProtocolBuffersModel`).
- **`PersistentProfile`** (`Profile.dat`, protobuf): `levelProfiles[]`, `ingameCredits`,
  `currentWorld`, `facebookAccessToken`, все флаги туториалов (см. 7.5), `saveGameVersion`
  (с миграциями: например, при выходе DLC1 все кредиты умножались на 5).
- **`LevelProfile`** (по одному на уровень, `globalIndex`): `vehiclePassedID`, `maxScore`,
  `freeBuildModeUnlocked`, `vehiclePassedID_freeBuildMode`, `unlockedTruckHints`,
  `unlockedJuggernautHints`, `isHintSelected` + `selectedHintInternalIndex`,
  флаги `hasPassedJuggernautTutorial` / `hasPassedCrazyLevelTutorial`.
- Кредиты хранятся в `HackerSafeInt` (обфускация от простого редактирования `Profile.dat`).

---

## 9. Монетизация и мета

### 9.1 Внутриигровая валюта (кредиты)

| Параметр | Значение |
|---|---|
| Стартовый баланс | 10 |
| Подсказка (трос/грузовик) | 1 кредит |
| Free Build на уровне | 5 кредитов |
| Пакет кредитов | 20 и 60 (IAP) |

Кредиты — не pay-to-win: ими покупают **удобство** (подсказки, песочница), а не прохождение.

### 9.2 Подсказки (`HintBridges`, `HintBridgeViewer`)

- В каждой сцене лежит эталонный мост `GhostBridgeR{region}L{level}`.
- Подсказки **постадийные**: «Get tips for possible solutions for the bridge in several stages.
  The last tip will show the completed bridge» (`LC_Message_Hints`). То есть первая стадия —
  намёк на форму, последняя — полный мост (`LC_Unlock_Hint_Solution`).
- Подсказки раздельные: для легковой, для грузовика, для танка (`truckHintCount`,
  `juggernautHintCount`, `unlockedTruckHints`, `unlockedJuggernautHints`).
- Выбранная подсказка запоминается в профиле уровня (`isHintSelected`, `selectedHintInternalIndex`).
- Открываются за кредиты: **1 кредит за стадию**, есть кнопка «купить все недостающие» с ценой
  `1 × недостающие`.
- В сцене есть отдельная кнопка `hintPanelButton`, в симуляции она прячется — подсказка живёт
  только в режиме стройки.

Это сильная механика: подсказка **показывает форму**, но не решает за игрока — всё равно надо
построить и уложиться в бюджет.

### 9.3 Free Build

- Открывается на уровне за 5 кредитов, либо глобально за IAP.
- В этом режиме можно строить из любых материалов без учёта доступности.
- Штраф: фиксированная часть очков не начисляется (см. 8.3).
- Итог: песочница есть, но она не ломает лидерборды.

### 9.4 Прочее

- Демо/полная версия: `isDemoVersion`, `shopURLFullVersion_*`, кнопка «OpenAppStoreButton»
  прямо в туториале (карточка `messageBoxWithAppStoreButtonPrefab`).
- Реклама: Chartboost, AdMob (free-версия).
- Соцсети: Facebook (постинг моста), GetSocial (инвайты, награды).
- Лидерборды: GameCenter / Google Play Games / GameCircle / Steam.

---

## 10. UI/UX флоу

```
StartMenu
   └─ Region (карта мира, узлы уровней с predecessors)
        └─ LevelLoadingScreen
             └─ Ingame
                  ├─ Build    (панель материалов, бюджет, Undo, подсказка)
                  ├─ Simulate (Play, пауза, рестарт, stress, +car/truck/tank)
                  ├─ Score    (Score / Bonus / Total, Retry, Next, Share, Rate)
                  ├─ Save / Load (5 слотов, превью)
                  └─ Tutorial (карточки)
```

**Карточка уровня на карте:** длина в метрах (`LC_Region_Length_Unit`) + иконки доступных материалов
(`LC_Region_Info_Materials`) + состояние (`region_node_todo` / `region_node_done` / `selected`).

**Экран очков:** «Score» (база), «Bonus» (машины), «Total» + похвала по типу машины +
«New high score!» + Retry / Next / Share / Rate.

**Тултипы** (`BridgeTooltip`): Simulation, Save, Load, Delete, Map, Wood, Steel, Concrete, Cable,
RunCars, RunTrucks, RestartSimulation, Pause, ShowStress, Edit, Music.

Тултипы — часть обучения: игрок может навести на любую кнопку и прочитать, что она делает,
не проходя туториал заново.

---

## 11. Что из этого переносится в Bridge Mad

### 11.1 Что уже есть (не дублировать)

| Механика BC | Аналог в Bridge Mad |
|---|---|
| Бюджет уровня | `session.level.budget`, `blueprint:cost()` |
| Разрешённые материалы | `level.materials` |
| Открытие материалов | `materials.unlock` (по индексу кампании) |
| Стресс на балках | `sim.lua`, стресс-цвет |
| Растяжение/сжатие | `max_t` / `max_c` / `rope` |
| Провал и повтор | `STATE_BUILD` / `STATE_DRIVE`, Reset |
| Эталонный мост | `level.solution` + `world/guide_view.lua` |
| Обучение без текста | `world/tutorial_view.lua` (пунктир + кольца + палец) |
| Машины с разной сложностью | `vehicles.lua` + звёзды (moto 1 / car 2 / truck 3) |
| Мягкая помощь | `budget_bonus` +25% после поражений |

### 11.2 Чего нет — по приоритету

#### P0. Стоимость узла

Сейчас цена = только метры. В BC узел стоит 200 при балке 4 м — и это меняет мету.

```lua
-- game/config/tuning.lua
M.JOINT_COST = 40   -- $ за новый узел (дерево 45/м × 4 м = 180 за балку)

-- game/bridge/blueprint.lua, M:cost()
local joints = 0
for _ in pairs(self.nodes) do joints = joints + 1 end
return self.total + joints * tuning.JOINT_COST
```

Показывать «−40» в момент создания узла, иначе игрок не поймёт, почему мост подорожал.

#### P0. Бетон / колонна

Единственный тип элемента, которого нет: неразрушимый, только на сжатие, только от анкера.

```lua
-- game/config/materials.lua
{
    id = "concrete", name_key = "mat_concrete", icon = "mat_concrete", visual = "beam_concrete",
    color = { 0.72, 0.72, 0.70 },
    cost = 250, max_len = 20, mass = 140, stiffness = 2.4e7,
    max_t = 0, max_c = 1.0e12,  -- только сжатие, не ломается
    strut = true,                -- новый флаг: работает только на сжатие (аналог rope наоборот)
    anchor_only = true,          -- должен начинаться или кончаться в анкере
    lock_nodes = true,           -- узлы на бетоне не двигаются
    damping = 30, unlock = 999,  -- открывается вручную через level.materials
},
```

Правки: `blueprint:check_beam` (проверка `anchor_only`), `physics/sim.lua` (ветка `strut`:
при растяжении усилие = 0), `world/build_input.lua` (запрет драга при `lock_nodes`).

#### P1. Отбор материалов на финале чаптера

```lua
-- game/config/materials.lua
function M.unlocked(index, allowed)   -- allowed = nil (всё открытое) или список id
    local out = {}
    for _, m in ipairs(M.list) do
        local ok = m.unlock <= index
        if allowed then
            ok = false
            for _, id in ipairs(allowed) do if id == m.id then ok = true end end
        end
        if ok then out[#out + 1] = m end
    end
    return out
end
```

В уровне: `materials = { "road", "wood" }, restrict = true`.

#### P1. Текстовые карточки онбординга

Сейчас туториал молчаливый — хорошо для первого уровня, плохо для объяснения бюджета и Undo.
Добавить 3–4 карточки на 1-й уровень и по одной на каждый новый материал.

```lua
-- world/tutorial_view.lua: очередь
-- steps = { { text_key, highlight, wait_event } }
-- wait_event = "beam_added" → шаг закрывается сам по событию, без кнопки
```

Готовые тексты под Bridge Mad (1-й уровень):

1. «Потяни от белой точки к белой — это твой первый пролёт.» (ждёт `beam_added`)
2. «Бюджет вверху — не лимит на красоту. Чем дешевле мост, тем больше очков.»
3. «▶ — машина поедет. Мост может сложиться, это нормально: попытки не ограничены.»
4. «Двойной тап по балке — удалить. ↩ — отменить.»

На каждый новый материал: «Трос держит только растяжение. Провис под весом — это нормально,
но сжатие он не держит» и т.д. — про физику, не про проценты.

#### P1. Счёт за остаток бюджета

```lua
-- при финише
score = base_score + math.floor(leftover * K)   -- K ≈ 0.7 (BC)
```
Показывать отдельной строкой «Остаток бюджета +1400». У тебя есть `stunt_score`, но нет «экономии» —
а именно она главный мотиватор реплея.

#### P2. Подсказка по кнопке

`guide_view.lua` уже рисует эталонные балки, но только после двух провалов и только на уровнях 3–5.
Дать кнопку «Подсказка» на любом уровне, но за rewarded-рекламу Poki (`poki_sdk.rewarded_break`).
Это и retention, и монетизация без pay-to-win.

#### P2. Кривая бюджета относительно `solution`

Посчитать `cost(solution)` по каждому уровню и выровнять зазор:

```
1-1: 500 при 360  → 1.39×  (норма для первого уровня: в BC 1.37×)
```

Скрипт: пройти по `chapter*.lua`, сложить `materials.beam_cost(mat, len)` по `solution` и сравнить
с `budget`. Ориентир по кампании: 1.35–1.45 на первых уровнях, 1.5–1.7 в середине, 1.7–1.9 на
сложных. Если **везде** 1.39 — игра не учит оптимизировать; если где-то 1.05 — это угадайка.

### 11.3 Чего НЕ копировать

- **Статическая нагрузка вместо вождения.** BC — про статику; Bridge Mad — про действие и порталы.
  Копировать надо *экономику уровня*, а не петлю.
- **Полноэкранные модалки на каждом шаге.** У BC это оправдано (2013 год, планшеты), у тебя
  визуальный туториал лучше — текста должно быть меньше.
- **Покупка уровней за кредиты.** В Poki-игре это раздражает; лучше rewarded-реклама на подсказку.

---

## 12. Сводная таблица «BC → Bridge Mad»

| Параметр | Bridge Constructor | Bridge Mad (сейчас) | Рекомендация |
|---|---|---|---|
| Цена дерева | 100/м | 45/м | — |
| Макс. длина дерева | 4.49 м | 4 м | — |
| Узел | 200 | 0 | +40 |
| Бюджет 1-го уровня | 1.37× минимума | 1.39× | кривая 1.35→1.9 |
| Длина уровней | 20–140 м | 3–20 м | — |
| Очки за остаток | 0.7 × остаток | нет | добавить |
| Второй проход | грузовик / танк | звёзды за машины | оставить |
| Подсказка | платная, на любом уровне | после 2 провалов, 3–5 ур. | кнопка + rewarded |
| Отбор материалов | на финалах регионов | нет | добавить |
| Бетон | есть | нет | добавить (P0) |
| Текстовые карточки | 12 штук | нет | 4–6 штук |

---

## 13. Инсайты второго порядка

Это то, что не видно при первом чтении кода, но хорошо объясняет, почему игра работает.

### 13.1 Аналитика: пять геймплейных событий на весь продукт

`Flurry.LogEvent` во всём проекте — это ровно пять смысловых геймплейных событий
(плюс покупки и клики по кросс-промо, которых немного):

| Событие | Параметры | Зачем |
|---|---|---|
| `PlayLevel_R{region}L{level}` | — (**timed**) | сколько игрок сидит в уровне (старт при загрузке, стоп при выходе) |
| `AccomplishedLevel` | `level`, `vehicle` | первый проход уровня и какой машиной |
| `BridgeBroke` | `level`, `vehicle` | где ломается мост и на какой машине |
| `ButtonPressed` | имя кнопки | общий трекинг UI |
| покупки | `HintUnlocked`, `UnlockFreeBuildMode`, `SlopeManiaBought`, `Dlc2TrainsBought`, `BuyFullversion` | воронка монетизации |

Никаких десятков кастомных событий. Фактически они меряют три вещи: **время в уровне**, **первый
проход** и **первое обрушение**. По этим трём числам видно и слишком лёгкие, и слишком сложные уровни.

`LevelController.Start` ставит timed-событие, `OnDestroy` — `EndTimedEvent`. То есть «время уровня»
считается автоматически, без ручной разметки.

**Перенос:** в Poki-игре тебе нужно ровно это же — `level_start`, `level_first_pass`,
`bridge_collapse`, `hint_shown`, `run_restart`. Всё остальное — шум.

### 13.2 Реклама: правило первых двух уровней

`LevelInterstitial` показывает fullscreen **только если** `region > 0 || level >= 2`.
То есть в регионе 0 первые два уровня — стерильные: игрок успевает понять ядро до первого
прерывания. Дальше реклама на трёх точках: `GameStart`, `LevelStart`, `LevelFinished`.

Демо-версия дополнительно крутит баннер кросс-промо каждые **180 секунд** в углу (0.33, 1),
и останавливает его при смене уровня (`AppearingBanner.stopOnLevelChange`).

**Перенос:** у тебя Poki-правило «не больше одного commercial_break на экране победы» — правило
BC «первые два уровня без рекламы» ровно про то же, но сильнее: оно про **первый опыт**, а не про
частоту.

### 13.3 Онбординг: триггеры не по номеру уровня, а по состоянию

`LateUpdateTutorials` — список из 15 проверок, которые выполняются каждый кадр, пока игрок
в режиме стройки. Каждая проверка — «пора показать сообщение?».

`CanShowTutorial()` — четыре условия сразу:

```
EntryScene.IsRunningFromEntryScene()      не запускали сцену напрямую из редактора
&& !Ingame.IsShowingMessage()             не висит другое сообщение
&& Ingame.IsInEditState()                 мы в режиме стройки, а не симуляции
```

Дальше сами триггеры — и вот тут начинается дизайн (в таблице сведены и карточки туториала,
и контекстные сообщения):

| Сообщение | Условие | Тип триггера |
|---|---|---|
| Бетон/трос/сталь | материал появился | по контенту уровня |
| **Чекпоинты** | `BridgeController.GetCheckpointCount() > 1` | **по содержимому уровня**, а не по номеру |
| **Подсказка** | `hasBridgeBroken && globalIndex >= (0,3)` | **по фрустрации**: только после первого обрушения |
| Мелкая сетка | `globalIndex >= (1,1)` | по прогрессу |
| Наклонные дороги | ровно `(5,0)` — первый уровень DLC1 | по индексу |
| Танк | уровень, где танк включён | по контенту |
| Crazy-уровень | `LevelController.isCrazyLevel` | по флагу уровня |
| Цветочные узлы (Easter) | ровно `(9,2)` | по индексу |

Два вывода:
1. **Механики объясняются по контенту** («в этом уровне есть чекпоинты — самое время сказать,
   что это чекпоинты»), а **миры — по индексу** («первый уровень DLC — тут про наклонные дороги»).
2. **Подсказка появляется в момент фрустрации** — после первого обрушения, но не раньше 4-го
   уровня. Это буквально таймер на боль игрока. У тебя `guide_view.lua` включается после двух
   провалов — тот же принцип, но без проверки «мост вообще ломался».

### 13.4 Подсказки: три стадии, а не одна

`HintBridgeViewer.maximumNumberOfHints = 3`. На каждый уровень и каждую машину — до трёх
стадий подсказки:

1. намёк на форму;
2. часть решения;
3. полный мост (`LC_Unlock_Hint_Solution`).

Игрок платит за стадию (`1 кредит`), поэтому подсказка — это ещё и **прогрессивная воронка**:
заплатил за первую, увидел, что почти получилось, заплатил за вторую.

**Перенос:** у тебя `solution` — это сразу полный ответ. Разбей его на 3 части (например,
только дорога → дорога + нижние раскосы → всё) и продавай стадии за rewarded-рекламу.

### 13.5 Левел-дизайн: длина уровня ≠ разрыв

На 0-0 длина уровня 20 м, а разрыв — **8 м** (по координатам эталона: от −4 до +4).
Остальное — подъездные дороги. Игрок видит «20 м» в карточке уровня (масштаб задачи), но строит
только 8 м (реальная работа).

Мотив: **длина в UI задаёт ожидание, геометрия задаёт задачу**. Если показать «8 м», уровень
покажется мелким; если показать «20 м», а строить 8 — ощущение масштаба без стоимости контента.

Дополнительно: в **этой сборке** мосты-призраки физически есть только у 0-0 и 0-1 — во всех
ассетах всего два префаба `GhostBridgeR0L0` и `GhostBridgeR0L1`, остальные сцены ссылаются на пустые
массивы подсказок. При этом `HintBridges`-компонент есть у всех восьми уровней, а
`maximumNumberOfHints = 3`. Скорее всего в полной версии подсказки есть везде, а в бесплатную
попали только первые два уровня — как демо механики.

### 13.6 «Опциональные уровни» — задел, который не реализовали

В коде есть ачивка `AllOptionalLevelsDone` с жёстким списком 10 уровней:
`(0,3) (0,6) (1,3) (1,6) (2,1) (2,5) (3,3) (3,6) (4,1) (4,5)`.

Но:
- `IsRegionAccomplished` проверяет **все** уровни региона (`for i in 0..count`);
- на карте мира каждый узел имеет ровно **одну** предшествующую связь — цепочка линейна;
- значит, пропустить эти уровни нельзя.

Вывод: «опциональность» в билде не реализована как ветвление. Скорее всего это либо наследие
более ранней версии карты, либо задел под ветки, который вырезали. Красивый пример того,
что в релизном коде остаются следы непринятых решений.

### 13.7 Физика: три приёма, которые делают обрушение «киношным»

1. **Корень вместо линейной пружины.** `F = k * sign(Δ) * sqrt(|Δ|/L) * 0.1`.
   При малой деформации элемент почти жёсткий, при большой — резко слабеет. Мост не «звенит»,
   а вязко провисает и рвётся.
2. **Разное сглаживание силы и цвета.** `LinkForceSmoothFactor = 3` (сила), `20` (цвет).
   Цвет реагирует быстрее — игрок видит перегрузку раньше, чем она станет фатальной.
3. **Ограничители скорости** (`MaxPhysicsVelocity = 5`, angular `10`) — чтобы обрушение не
   превращалось в физический взрыв и не ломало симуляцию на слабом железе.

Плюс мелочи:
- **Радиус попадания зависит от платформы:** `JOINT_SELECTION_RADIUS` = **0.75** для тача против
  **0.1** для мыши в тех же world-единицах — палец получает в 7.5 раза больше допуска. И радиус
  масштабируется зумом (`zoom/10 × radius`, но не меньше базового), поэтому на отдалённой камере
  попадать не сложнее, чем на приближённой. Это важнее, чем кажется: именно отсюда «палец слушается».
- `jointSnapRadius = 0.5` объявлен, но нигде не используется — мёртвый код, след другой реализации
  снапа. Хороший пример того, что по декомпиляции видно и недоделанное.
- `ELEMENT_REMOVAL_RADIUS` = 1.0 (тач) против 0.1 (мышь) — удалять балку пальцем тоже проще в 10 раз.
- `maxTouchSpeedForReducedFPS = 0.5` — на низком FPS быстрые свайпы игнорируются, чтобы случайный
  проезд пальцем не строил балку.
- `PreventSleeping.duration = 40f` на входе в уровень — экран не гаснет 40 секунд, пока игрок думает.
- `combineStaticMeshesAtRuntime` — статичная геометрия батчится при загрузке уровня.

### 13.8 Рендер стресса: вершинные цвета

Стресс — это не параметр шейдера и не отдельный материал. У меша балки есть массив вершинных
цветов (`_vertexColors`), и цвет интерполируется вдоль балки. Отсюда:
- градиент «зелёный у опоры → красный в середине» получается бесплатно;
- одна и та же балка может быть зелёной с одного конца и красной с другого;
- нет овердро на смену материала.

Для Bridge Mad, где балки — воксельные блоки, аналог: вершинный цвет или vertex tint per-instance,
а не переключение материала.

### 13.9 Локализация: 256 ключей и +55% на русском

| Язык | Ключей | Размер |
|---|---|---|
| English | 256 | 17.8 КБ |
| Russian | 256 | **27.5 КБ** (+55%) |
| French | 256 | 20.3 КБ |
| Japanese | 256 | 21.2 КБ |
| Chinese (The9) | 106 | 6.2 КБ — **отдельный файл для китайского паблишера** |

Практические выводы:
- **UI должен терпеть +60% длины строки.** Русский — худший случай среди «нормальных» языков.
- Китайскому паблишеру отдали урезанный набор (106 ключей) — то есть локализация шла не целиком,
  а по объёму фичи.
- В таблице уровней десятичная запятая (`63,75`) — данные готовились под европейскую локаль.

### 13.10 Дев-практики, которые видно в билде

- `Cheat.unlockAllGameFeatures` включается автоматически, если сцена запущена **не** из `EntryScene`
  (то есть при запуске уровня напрямую в редакторе). Удобно и опасно: такой же флаг уехал в релиз,
  но закрыт проверкой `EntryScene`.
- `HackerSafeInt` для кредитов — минимальная защита от правки `Profile.dat`.
- `AppNotGenuine` в аналитике — они отслеживали пиратские сборки.
- `ReferenceChecker.Check(...)` — рантайм-проверка, что в префабе назначены все ссылки;
  разработчики ловили «забыл привязать префаб» на старте сцены, а не в момент падения.

---

## 14. Что из инсайтов второго порядка стоит забрать в Bridge Mad

| Инсайт | Что сделать | Стоимость |
|---|---|---|
| Аналитика из 5 событий | `level_start`, `level_first_pass`, `bridge_collapse`, `hint_shown`, `run_restart` | 1 час |
| Первые 2 уровня без рекламы | условие в показе commercial_break | 10 минут |
| Триггер по фрустрации | показывать подсказку после первого обрушения, не раньше 3-го уровня | 30 минут |
| Триггер по контенту | сообщение про механику — когда она реально встретилась в уровне | 1 час |
| Стадии подсказки | разбить `solution` на 3 части и выдавать по rewarded-рекламе | 1 день |
| Длина уровня ≠ разрыв | показывать в карточке общую длину, а строить только пролёт | уже так |
| Вершинный цвет стресса | красить блок по нагрузке, а не менять материал | 1 день |
| Демо-баннер каждые 180 с | не нужно в Poki | — |

#!/usr/bin/env python3
"""data/caffeine_beverages_ko.json 스키마·값 검증.

    python3 tools/validate_data.py

검사 항목
  • 필수 필드와 타입, id/브랜드/이름 중복
  • variant: volume_ml > 0, caffeine_mg >= 0, confidence 허용값, label 중복
  • 100ml당 카페인 농도가 0~400mg 범위인지 (비현실적 값 차단)
  • source_id 가 sources 목록에 있는지
  • 요약 통계 출력 (브랜드·항목·용량 수, 추정값 개수)
"""

import json
import pathlib
import sys

CONFIDENCE = {'official', 'label', 'mfds', 'secondary', 'estimated'}
CATEGORIES = {'franchise', 'rtd', 'energy', 'tea_soda', 'etc'}
REQUIRED_ITEM = {'id', 'brand', 'brand_id', 'name', 'category', 'variants', 'source_id'}


def fail(message, errors):
    errors.append(message)


def main():
    root = pathlib.Path(__file__).resolve().parent.parent
    path = root / 'data' / 'caffeine_beverages_ko.json'
    data = json.loads(path.read_text(encoding='utf-8'))
    errors = []

    if data.get('schema_version') != 1:
        fail('schema_version != 1', errors)
    sources = {s['id'] for s in data.get('sources', [])}
    if len(sources) != len(data.get('sources', [])):
        fail('source id 중복', errors)

    items = data.get('items', [])
    if not items:
        fail('items 비어 있음', errors)

    ids = set()
    names = set()
    variants_total = 0
    estimated = 0
    per_category = {}
    brands = set()

    for item in items:
        missing = REQUIRED_ITEM - set(item)
        if missing:
            fail(f"{item.get('id', '?')}: 필드 누락 {sorted(missing)}", errors)
            continue
        if item['id'] in ids:
            fail(f"id 중복: {item['id']}", errors)
        ids.add(item['id'])
        if item['category'] not in CATEGORIES:
            fail(f"{item['id']}: 잘못된 category {item['category']}", errors)
        if item['source_id'] not in sources:
            fail(f"{item['id']}: 없는 source_id {item['source_id']}", errors)
        if not item['name'].strip() or not item['brand'].strip():
            fail(f"{item['id']}: 이름/브랜드 공백", errors)
        key = (item['brand'], item['name'])
        if key in names:
            fail(f"브랜드+이름 중복: {key}", errors)
        names.add(key)

        variants = item['variants']
        if not variants:
            fail(f"{item['id']}: variant 없음", errors)
        labels = set()
        for variant in variants:
            variants_total += 1
            label = variant.get('label', '')
            if not label:
                fail(f"{item['id']}: variant label 없음", errors)
            if label in labels:
                fail(f"{item['id']}: variant label 중복 {label}", errors)
            labels.add(label)
            volume = variant.get('volume_ml')
            mg = variant.get('caffeine_mg')
            if not isinstance(volume, (int, float)) or volume <= 0:
                fail(f"{item['id']}/{label}: volume_ml={volume}", errors)
            if not isinstance(mg, (int, float)) or mg < 0:
                fail(f"{item['id']}/{label}: caffeine_mg={mg}", errors)
            if variant.get('confidence') not in CONFIDENCE:
                fail(f"{item['id']}/{label}: confidence={variant.get('confidence')}", errors)
            if variant.get('confidence') == 'estimated':
                estimated += 1
            # 액체 기준 농도 검사 (고형·기준값 항목은 제외)
            if (item['category'] != 'etc' and isinstance(volume, (int, float))
                    and isinstance(mg, (int, float)) and volume >= 20):
                per100 = mg / volume * 100
                if per100 > 400:
                    fail(f"{item['id']}/{label}: 100ml당 {per100:.1f}mg — 비현실적", errors)

        per_category[item['category']] = per_category.get(item['category'], 0) + 1
        brands.add(item['brand'])

    print('── 음료 DB 검증 ─────────────────────────────')
    print(f'파일           : {path.relative_to(root)}')
    print(f'기준일         : {data.get("checked_at")}')
    print(f'브랜드         : {len(brands)}')
    print(f'음료 항목      : {len(items)}')
    print(f'용량 variant   : {variants_total}')
    print(f'추정(estimated): {estimated}')
    print('카테고리       : ' + ', '.join(f'{k} {v}' for k, v in sorted(per_category.items())))
    print(f'출처           : {len(sources)}곳')

    if errors:
        print(f'\n실패 {len(errors)}건:')
        for error in errors:
            print('  ✗ ' + error)
        sys.exit(1)
    print('\n✓ 모든 검사 통과')


if __name__ == '__main__':
    main()

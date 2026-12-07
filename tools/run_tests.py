#!/usr/bin/env python3
"""quickjs로 js/caffeine.js + tests/caffeine.test.js 를 실제 실행해 검증한다.

    python3 tools/run_tests.py

quickjs가 없으면 `pip install quickjs` 후 실행한다.
(브라우저에서는 개발자 콘솔에서 같은 테스트 파일을 그대로 실행할 수 있다.)
"""

import json
import pathlib
import sys

try:
    import quickjs
except ImportError:
    sys.exit('quickjs 없음: pip install quickjs')


def main():
    root = pathlib.Path(__file__).resolve().parent.parent
    ctx = quickjs.Context()
    ctx.eval((root / 'js' / 'caffeine.js').read_text(encoding='utf-8'))
    ctx.eval((root / 'tests' / 'caffeine.test.js').read_text(encoding='utf-8'))
    raw = ctx.eval('JSON.stringify(__TEST_RESULT__)')
    result = json.loads(raw)

    for failure in result['failures']:
        print('  FAIL  ' + failure)
    total = result['passed'] + result['failed']
    print(f"caffeine.test.js: {result['passed']}/{total} passed")
    if result['failed']:
        sys.exit(1)


if __name__ == '__main__':
    main()

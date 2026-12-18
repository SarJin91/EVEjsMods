# scenePerfFix: sources

## carbonengine/destiny

`test/destinyBallpark.test.js` checks the EveJS movement engine (`server/src/space/destiny/simulation/evolve.js`, loaded read-only) against expected values copied from the CCP Games Destiny test suite. Only the expected numbers and the setup of each case were taken (ball parameters from `create_space_ball`, the 4-decimal comparison from `assertListOfPointsAlmostEqual`); no Python code was copied.

- Repository: https://github.com/carbonengine/destiny
- Commit: `114e89fa584f0e1a81eb0a679aabf41af8870072`
- Files the values come from:
  - `python/destiny/test/helpers.py` (`create_space_ball`, `assertListOfPointsAlmostEqual`)
  - `python/destiny/test/ballpark/evolve/test_goto.py` (`TestGoto.test_goto_direction`)
  - `python/destiny/test/ballpark/evolve/test_stop.py` (`TestStop.test_stop_ball_in_goto_mode`)
  - `python/destiny/test/ballpark/evolve/test_follow.py` (`TestFollow.test_follow_stopped_ball`)
  - `python/destiny/test/ballpark/evolve/test_warp.py` (`TestWarp.test_warpto`)
  - `python/destiny/test/ballpark/evolve/test_orbit.py` (`TestOldOrbit.test_orbit_ball`)
- Licence (`LICENSE.md` at that commit):

```text
MIT License

Copyright (c) 2026 CCP Games

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

The test files themselves carry the header `Copyright © 2015 CCP ehf.`; CCP game content and trademarks are not covered by this licence.

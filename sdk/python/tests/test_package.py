import re

import tracelyth


def test_version_is_exposed() -> None:
    assert re.fullmatch(r"\d+\.\d+\.\d+.*", tracelyth.__version__)

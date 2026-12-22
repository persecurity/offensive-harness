"""Minimal MCP readiness helpers used when the HexStrike copy is absent."""


async def check_hexstrike():
    return True


async def check_graphiti():
    return True


async def check():
    await check_hexstrike()
    try:
        await check_graphiti()
    except Exception as error:
        raise RuntimeError('graphiti') from error

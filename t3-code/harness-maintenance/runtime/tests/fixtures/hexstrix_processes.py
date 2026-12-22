"""Test double for HexStrike process helpers imported by runtime modules."""


def spawn(*args, **kwargs):
    raise RuntimeError('hexstrix_processes.spawn is unavailable in offline tests')


def terminate(*args, **kwargs):
    return None

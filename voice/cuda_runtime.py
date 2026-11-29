import ctypes
import os
import sys
from pathlib import Path

_handles = []

def configure_cuda():
    if sys.platform != 'win32':
        return
    root = Path(sys.prefix) / 'Lib' / 'site-packages' / 'nvidia'
    dirs = sorted({p.parent for p in root.rglob('*.dll')})
    for directory in dirs:
        _handles.append(os.add_dll_directory(str(directory)))
    os.environ['PATH'] = os.pathsep.join([*(str(p) for p in dirs), os.environ.get('PATH', '')])

def verify_cuda():
    configure_cuda()
    for name in ('cublas64_12.dll', 'cudnn64_9.dll'):
        ctypes.WinDLL(name)
    print('[CUDA] cuBLAS and cuDNN loaded.')

if __name__ == '__main__':
    verify_cuda()

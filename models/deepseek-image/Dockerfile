# Official llama.cpp CUDA runtime, pinned to the inspected amd64 manifest.
FROM ghcr.io/ggml-org/llama.cpp@sha256:4ede2c4bbd36304eab85778b25e0016a290c653a05a12398470bb5ad17af8395
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/worker
ENV PATH="/opt/worker/bin:${PATH}" PYTHONUNBUFFERED=1
ENV LD_LIBRARY_PATH="/app:${LD_LIBRARY_PATH}"
WORKDIR /opt/deepseek
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY worker.py .
ENTRYPOINT ["/opt/worker/bin/python", "/opt/deepseek/worker.py"]

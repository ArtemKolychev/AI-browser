FROM ubuntu:22.04

# Install dependencies and runtime libraries
RUN apt-get update && apt-get install -y \
    build-essential \
    cmake \
    git \
    curl \
    libcurl4-openssl-dev \
    libgomp1 \
    && rm -rf /var/lib/apt/lists/*

# Clone and build llama.cpp
WORKDIR /app
RUN git clone https://github.com/ggerganov/llama.cpp.git && \
    cd llama.cpp && \
    mkdir build && \
    cd build && \
    cmake .. -DLLAMA_CURL=ON -DLLAMA_BLAS=OFF && \
    cmake --build . --config Release -j $(nproc) && \
    cp bin/llama-server /usr/local/bin/llama-server && \
    ldd /usr/local/bin/llama-server

# Keep build directory to preserve shared libraries
# Instead of removing, we'll copy needed libraries
RUN cd /app/llama.cpp/build && \
    mkdir -p /usr/local/lib && \
    find . -name "*.so*" -exec cp {} /usr/local/lib/ \; || true && \
    ldconfig

# Now we can cleanup build files
RUN rm -rf /app/llama.cpp

WORKDIR /models

# Expose port
EXPOSE 8000

# Health check endpoint will be available at /health
HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=3 \
  CMD curl -f http://localhost:8000/health || exit 1

# Run llama-server
ENTRYPOINT ["/usr/local/bin/llama-server"]

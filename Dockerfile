FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive
ENV PYTHONUNBUFFERED=1

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    python3-pip \
    python3-matplotlib \
    mininet \
    openvswitch-switch \
    iproute2 \
    iperf3 \
    ethtool \
    iputils-ping \
    procps \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /workspace
COPY . /workspace

# Ensure scripts keep LF endings when built from Windows checkouts
RUN sed -i 's/\r$//' /workspace/scripts/preflight.sh && chmod +x /workspace/scripts/preflight.sh

CMD ["bash", "-c", "service openvswitch-switch start && bash /workspace/scripts/preflight.sh && exec bash"]

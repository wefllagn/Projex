ARG JAVA_BASE
FROM ${JAVA_BASE}
RUN apt-get update -qq && apt-get install -y --no-install-recommends \
    fontconfig=2.13.1-4.2ubuntu5 \
    fonts-dejavu-core=2.37-2build1 \
    libx11-6=2:1.7.5-1ubuntu0.4 \
    libxext6=2:1.3.4-1build1 \
    libxi6=2:1.8-1ubuntu0.2 \
    libxtst6=2:1.2.3-1ubuntu0.22.04.1 \
    libxrender1=1:0.9.10-1ubuntu0.22.04.1 \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /work
USER 65534:65534
ENTRYPOINT []

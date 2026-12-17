ARG JAVA_BASE
FROM ${JAVA_BASE}
RUN apt-get update -qq && apt-get install -y --no-install-recommends \
    tigervnc-standalone-server=1.12.0+dfsg-4ubuntu0.22.04.1 \
    fonts-dejavu-core=2.37-2build1 \
 && rm -rf /var/lib/apt/lists/*
USER 65534:65534
ENTRYPOINT []

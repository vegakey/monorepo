FROM --platform=linux/amd64 ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391 AS tools

RUN apt-get update && apt-get install -y --no-install-recommends \
      bubblewrap build-essential ca-certificates curl pkg-config zstd \
    && rm -rf /var/lib/apt/lists/*

# Anneal 0.2.0-alpha.16: source and published toolchain from the same commit.
RUN curl -fL --retry 3 -o /tmp/anneal-source.tar.gz \
      https://codeload.github.com/google/anneal/tar.gz/8e11dc48c59aa7c424bfe855aafac4a9766523b8 \
    && echo '8ac91ec4363b560bdc65f49ee7ca3bd9d047d22673d9d90ac8517252a8abeb4b  /tmp/anneal-source.tar.gz' | sha256sum -c - \
    && mkdir -p /opt/anneal-source \
    && tar -xzf /tmp/anneal-source.tar.gz --strip-components=1 -C /opt/anneal-source \
    && rm /tmp/anneal-source.tar.gz

RUN curl -fL --retry 3 -o /tmp/anneal-toolchain.tar.zst \
      https://github.com/google/anneal/releases/download/anneal-toolchain-8e11dc48c59a-a9789be44093a2e1/anneal-toolchain-linux-x86_64.tar.zst \
    && echo 'a9789be44093a2e13e6fc375b256c9c6d1cb09325784fdaa825f4bca9e41f87c  /tmp/anneal-toolchain.tar.zst' | sha256sum -c - \
    && mkdir -p /opt/anneal \
    && tar --zstd -xf /tmp/anneal-toolchain.tar.zst -C /opt/anneal \
    && rm /tmp/anneal-toolchain.tar.zst

ENV PATH="/opt/anneal/rust/bin:${PATH}"
RUN cargo build --locked --release --no-default-features \
      --manifest-path /opt/anneal-source/Cargo.toml -p cargo-anneal \
    && install /opt/anneal-source/target/release/cargo-anneal /usr/local/bin/cargo-anneal \
    && rm -rf /opt/anneal-source/target /root/.cargo/registry

WORKDIR /work

FROM tools AS native
ENTRYPOINT ["cargo-anneal", "verify", "--capture", "/opt/anneal/bin/anneal-rustc-capture", "--sysroot", "/opt/anneal/rust", "--lean", "/opt/anneal/lean/bin/lean", "--prebuilt-dir", "/opt/anneal/share/anneal/prebuilt"]

# Boot a real x86 Linux kernel on ARM hosts. User-mode emulators such as
# Rosetta do not expose the executable mappings required by stock capture.
FROM tools AS guest
RUN apt-get update && apt-get install -y --no-install-recommends \
      busybox-static initramfs-tools linux-image-virtual \
    && printf '%s\n' virtio_pci virtio_blk squashfs 9p 9pnet_virtio \
      >> /etc/initramfs-tools/modules \
    && update-initramfs -u -k all \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /evidence /root/.cache /run
COPY guest-init.sh /usr/local/bin/verify-guest
RUN chmod +x /usr/local/bin/verify-guest

FROM --platform=$BUILDPLATFORM ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391 AS guest-image
RUN apt-get update && apt-get install -y --no-install-recommends squashfs-tools \
    && rm -rf /var/lib/apt/lists/*
COPY --from=guest / /guest
RUN mkdir /vm \
    && cp /guest/boot/vmlinuz-* /vm/vmlinuz \
    && cp /guest/boot/initrd.img-* /vm/initrd \
    && rm -rf /guest/boot \
    && mksquashfs /guest /vm/root.squashfs -noappend -comp zstd -Xcompression-level 3 -processors 2 -mem 512M

FROM --platform=$BUILDPLATFORM ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391 AS emulated
RUN apt-get update && apt-get install -y --no-install-recommends qemu-system-x86 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=guest-image /vm /vm
COPY run-vm.sh /usr/local/bin/run-vm
RUN chmod +x /usr/local/bin/run-vm
WORKDIR /work
ENTRYPOINT ["/usr/local/bin/run-vm"]

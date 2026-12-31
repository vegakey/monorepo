//! Test-only binary IPC producer. Pipe stdout directly to verify-native.ts;
//! stdout contains raw secret bytes and must never be saved or logged.
use std::io::{self, Write};
use std::time::Instant;
use vega_native::{vega_native_generate, vega_native_keypair_clear, VegaNativeKeypair};

struct Pair(VegaNativeKeypair);
impl Drop for Pair {
    fn drop(&mut self) {
        unsafe { vega_native_keypair_clear(&mut self.0) };
    }
}
fn main() -> io::Result<()> {
    let benchmark = std::env::args().any(|arg| arg == "--benchmark");
    let samples = if benchmark { 30 } else { 1 };
    let mut stdout = io::stdout().lock();
    for algorithm in 1..=4 {
        let mut elapsed = Vec::new();
        for _ in 0..samples {
            let mut pair = Pair(unsafe { std::mem::zeroed() });
            let start = Instant::now();
            let status = unsafe { vega_native_generate(algorithm, &mut pair.0) };
            elapsed.push(start.elapsed().as_secs_f64() * 1000.0);
            assert_eq!(status, 0, "native generation failed");
            if !benchmark {
                // Length-delimited binary, no JSON/base64/hex/string secrets.
                for length in [
                    algorithm,
                    pair.0.public_key_len,
                    pair.0.secret_key_len,
                    pair.0.parameter_len,
                ] {
                    stdout.write_all(&length.to_le_bytes())?;
                }
                stdout.write_all(&pair.0.public_key[..pair.0.public_key_len as usize])?;
                stdout.write_all(&pair.0.secret_key[..pair.0.secret_key_len as usize])?;
                stdout.write_all(&pair.0.parameter[..pair.0.parameter_len as usize])?;
            }
        }
        if benchmark {
            elapsed.sort_by(f64::total_cmp);
            println!("algorithm={algorithm} samples={samples} min_ms={:.3} median_ms={:.3} p95_ms={:.3} max_ms={:.3}",
                elapsed[0], elapsed[samples / 2], elapsed[(samples * 95 / 100).min(samples - 1)], elapsed[samples - 1]);
        }
    }
    Ok(())
}

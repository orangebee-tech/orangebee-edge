//! Browser-side boundary. Holds only the last request and response in page memory.
//! Two length-delimited UTF-8 inputs. The browser never supplies a raw pointer.
use std::{
    cell::RefCell,
    collections::HashMap,
    fmt::Write,
    hash::{Hash, Hasher},
};
include!("../mapping.rs");
mod intent;
#[no_mangle]
pub extern "C" fn identify_task() -> u32 {
    IO.with_borrow(|io| {
        if io.len() > 4096 { return 0; }
        std::str::from_utf8(io).map(intent::predict).unwrap_or(0)
    })
}

thread_local! {
    static IO: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}
fn compare(before: &str, after: &str, first: bool) -> String {
    let a = if first && before.is_empty() {
        Report::default()
    } else {
        check(before)
    };
    let b = check(after);
    let mut output = String::new();
    if a.issues + b.issues > 0 {
        writeln!(output, "ERR\t{}\t{}", a.issues, b.issues).unwrap();
        for (label, r) in [("基准", a), ("候选", b)] {
            for msg in r.messages {
                writeln!(output, "{label}\t{msg}").unwrap();
            }
        }
        return output;
    }
    let mut details = Vec::new();
    let count = diff(&a.points, &b.points, |s| details.push(s));
    writeln!(
        output,
        "OK\t{}\t{}\t{count}",
        a.points.len(),
        b.points.len()
    )
    .unwrap();
    // CLI messages contain only validated identifiers. Sort to avoid random review order.
    details.sort_by_key(|s| {
        s.split_whitespace()
            .nth(1)
            .and_then(|n| n.parse::<u16>().ok())
            .unwrap_or(0)
    });
    for item in details {
        writeln!(output, "{item}").unwrap();
    }
    output
}
#[no_mangle]
pub extern "C" fn reserve_input(length: usize) -> *mut u8 {
    if length > 4_000_000 {
        return std::ptr::null_mut();
    }
    IO.with_borrow_mut(|io| {
        io.resize(length, 0);
        io.as_mut_ptr()
    })
}
#[no_mangle]
pub extern "C" fn inspect_maps(split: usize, first: u32) -> usize {
    IO.with_borrow_mut(|io| {
        let Some(Ok((a, b))) = io.split_at_checked(split).map(|(a, b)| {
            std::str::from_utf8(a).and_then(|l| std::str::from_utf8(b).map(|r| (l, r)))
        }) else {
            return 0;
        };
        *io = compare(a, b, first == 1).into_bytes();
        io.len()
    })
}
#[no_mangle]
pub extern "C" fn output_ptr() -> *const u8 {
    IO.with_borrow(|io| io.as_ptr())
}
// 0 good, 1 source rejected, 2 stale, 3 link down. No value is current unless good.
#[no_mangle]
pub extern "C" fn quality(link: u32, valid: u32, age_ms: u32, ttl_ms: u32) -> u32 {
    if link == 0 {
        3
    } else if age_ms >= ttl_ms {
        2
    } else if valid == 0 {
        1
    } else {
        0
    }
}

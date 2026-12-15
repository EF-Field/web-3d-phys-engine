//! The module's memory as the TypeScript side asks for it: blocks of whole 16-byte steps,
//! aligned to 16 bytes so a plane can be read as vectors.

use std::alloc::{alloc_zeroed, dealloc, Layout};

const ALIGN: usize = 16;

fn layout(bytes: u32) -> Layout {
    let size = (bytes as usize).max(1).next_multiple_of(ALIGN);
    Layout::from_size_align(size, ALIGN).expect("block size")
}

/// A zeroed block of at least `bytes` bytes; 0 when there is no memory for it.
#[no_mangle]
pub extern "C" fn kernels_alloc(bytes: u32) -> *mut u8 {
    unsafe { alloc_zeroed(layout(bytes)) }
}

/// Gives back a block `kernels_alloc(bytes)` returned.
///
/// # Safety
/// `block` must come from `kernels_alloc` called with the same `bytes`, and not be freed yet.
#[no_mangle]
pub unsafe extern "C" fn kernels_free(block: *mut u8, bytes: u32) {
    if !block.is_null() {
        dealloc(block, layout(bytes));
    }
}

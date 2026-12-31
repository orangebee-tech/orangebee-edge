//! Pure design rules. Fixture times are minutes since 08:00. No I/O.
#[no_mangle]
pub extern "C" fn actual(line: u32, minute: u32) -> i32 {
    if minute > 120 {return -1;}
    let n = minute as i32;
    // Move a few cars between adjacent 5-minute bins without changing the shift total.
    let extra = i32::from(minute % 10 >= 5 && minute < 100);
    match line {
        1 => n.min(102) - extra,
        2 => n + extra * (if minute/10 % 3 == 0 {1} else {-1}),
        3 => n - (n/20).min(4) + extra * (if minute/10 % 4 == 2 {1} else {0}),
        0 => (1..=3).map(|k| actual(k, minute)).sum(),
        _ => -1,
    }
}
#[no_mangle]
pub extern "C" fn gap(plan:i32, count:i32) -> i32 {
    if plan <= 0 || count < 0 { -1 } else { (plan-count).max(0) }
}
#[no_mangle]
pub extern "C" fn candidate(first_line:u32,first_node:u32,line:u32,node:u32,delta_ms:i32,is_comms:u32,safety:u32,clock_good:u32)->bool{
    first_line>0 && first_node>0 && first_line==line && first_node==node
    && (0..=2000).contains(&delta_ms) && is_comms==1 && safety==0 && clock_good==1
}
// temperatures in tenths of a degree, absent samples preserve the previous state
#[no_mangle]
pub extern "C" fn high_alarm(previous:i32,valid:u32,reading:i32,limit:i32,clear:i32)->i32 {
    if clear>limit {return -1}
    if valid!=1 {return previous}
    if reading>limit {1} else if reading<=clear {0} else {previous}
}
#[no_mangle]
pub extern "C" fn recovered(good_members:u32,expected:u32,consecutive:u32)->bool {
    expected>0 && good_members==expected && consecutive>=3
}
#[no_mangle]
pub extern "C" fn can_close(owned:u32,restored:u32,connected:u32,chars:u32,closed:u32)->bool {
    owned==1 && restored==1 && connected==1 && (1..=120).contains(&chars) && closed==0
}

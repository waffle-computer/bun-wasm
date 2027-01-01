//! The part of `native.sqlite` that only `node:sqlite` uses (src/js/node_sqlite.ts): connection
//! settings and limits, a row at a time as an array, column origins, whole images and online backup.
//! It shares the handles of the parent module.

use super::*;

/// A backup in progress, with the connection to its destination.
struct Backup {
    task: *mut ffi::sqlite3_backup,
    target: *mut ffi::sqlite3,
}

impl Drop for Backup {
    fn drop(&mut self) {
        // SAFETY: both pointers are live until here; `finish` accepts a null task.
        unsafe {
            ffi::sqlite3_backup_finish(self.task);
            sqlite3_close_v2(self.target);
        }
    }
}

type Backups = Rc<RefCell<HashMap<u32, Backup>>>;

pub(super) fn install(t: &mut Table, reg: &Shared) {
    install_settings(t, reg);
    install_statements(t, reg);
    install_images(t, reg);
    install_backups(t, reg);
}

fn c_name(text: &str) -> Result<CString> {
    CString::new(text).map_err(|_| NativeError::type_error("Expected a name without NUL bytes"))
}

/// The error behind a call that reports only in its return code.
fn returned(db: *mut ffi::sqlite3, code: c_int) -> NativeError {
    // SAFETY: `db` is open.
    let on_handle = unsafe { ffi::sqlite3_extended_errcode(db) };
    if on_handle & 0xff == code & 0xff {
        return sqlite_error(db);
    }
    coded(code)
}

fn coded(code: c_int) -> NativeError {
    // SAFETY: `errstr` returns static text.
    let message = lossy(unsafe { ffi::sqlite3_errstr(code) });
    NativeError::error(message)
        .named("SQLiteError")
        .prop("errno", code)
}

fn install_settings(t: &mut Table, reg: &Shared) {
    let r = reg.clone();
    t.add("sqlite.configure", move |a| {
        let db = r.borrow().open_db(handle(&a, 0)?)?;
        // SAFETY: `db` is open; each of these settings takes an int and an optional out pointer.
        let rc =
            unsafe { ffi::sqlite3_db_config(db, a.i32(1)?, a.i32(2)?, ptr::null_mut::<c_int>()) };
        if rc != ffi::SQLITE_OK {
            return Err(returned(db, rc));
        }
        Ok(Val::Undefined)
    });
    let r = reg.clone();
    t.add("sqlite.busyTimeout", move |a| {
        let db = r.borrow().open_db(handle(&a, 0)?)?;
        // SAFETY: `db` is open.
        unsafe { ffi::sqlite3_busy_timeout(db, a.i32(1)?) };
        Ok(Val::Undefined)
    });
    let r = reg.clone();
    // Sets a limit and returns the one before; a negative value only reads.
    t.add("sqlite.limit", move |a| {
        let db = r.borrow().open_db(handle(&a, 0)?)?;
        // SAFETY: `db` is open.
        Ok(unsafe { ffi::sqlite3_limit(db, a.i32(1)?, a.i32(2)?) }.into())
    });
    t.add("sqlite.errorText", |a| {
        // SAFETY: `errstr` returns static text for every code.
        Ok(lossy(unsafe { ffi::sqlite3_errstr(a.i32(0)?) }).into())
    });
    let r = reg.clone();
    t.add("sqlite.fileName", move |a| {
        let db = r.borrow().open_db(handle(&a, 0)?)?;
        let schema = c_name(a.str(1)?)?;
        // SAFETY: `db` is open; the name lives as long as the connection.
        let name = lossy(unsafe { ffi::sqlite3_db_filename(db, schema.as_ptr()) });
        if name.is_empty() {
            return Ok(Val::Null);
        }
        Ok(name.into())
    });
    let r = reg.clone();
    t.add("sqlite.script", move |a| {
        let db = r.borrow().open_db(handle(&a, 0)?)?;
        let sql = CString::new(a.str(1)?.split('\0').next().unwrap_or_default())
            .map_err(|_| throw_error("Expected SQL"))?;
        // SAFETY: `db` is open; no callback, and the message is read from the connection.
        let rc =
            unsafe { ffi::sqlite3_exec(db, sql.as_ptr(), None, ptr::null_mut(), ptr::null_mut()) };
        if rc != ffi::SQLITE_OK {
            return Err(sqlite_error(db));
        }
        Ok(Val::Undefined)
    });
}

fn origins(stmt: *mut ffi::sqlite3_stmt, i: c_int) -> Val {
    // SAFETY: `stmt` is live and `i` one of its columns.
    let texts = unsafe {
        [
            ffi::sqlite3_column_origin_name(stmt, i),
            ffi::sqlite3_column_database_name(stmt, i),
            ffi::sqlite3_column_name(stmt, i),
            ffi::sqlite3_column_table_name(stmt, i),
            ffi::sqlite3_column_decltype(stmt, i),
        ]
    };
    let text = |raw: *const c_char| match raw.is_null() {
        true => Val::Null,
        false => Val::Str(lossy(raw)),
    };
    Val::Array(texts.map(text).to_vec())
}

fn install_statements(t: &mut Table, reg: &Shared) {
    let r = reg.clone();
    // A statement that binds every number as REAL, as Node does; 0 for SQL without a statement.
    t.add("sqlite.prepareNode", move |a| {
        let id = handle(&a, 0)?;
        let db = r.borrow().open_db(id)?;
        let stmt = prepare_raw(db, a.str(1)?, a.u32(2)?)?;
        if stmt.is_null() {
            return Ok(0u32.into());
        }
        Ok(r.borrow_mut()
            .add_stmt(Stmt {
                ptr: stmt,
                db: id,
                owned: true,
                finalized_by_close: false,
                executed: false,
                real_numbers: true,
            })
            .into())
    });
    let r = reg.clone();
    // The next row as an array with BigInt integers, or null at the end. `first` starts over.
    t.add("sqlite.nextRow", move |a| {
        let id = handle(&a, 0)?;
        let stmt = match a.bool(2) {
            true => start(&r, id, a.array(1))?,
            false => r.borrow().live_stmt(id)?,
        };
        if !step(stmt)? {
            r.borrow().reset(id);
            return Ok(Val::Null);
        }
        // SAFETY: `stmt` is on a row.
        let count = unsafe { ffi::sqlite3_column_count(stmt) };
        Ok(Val::Array(
            (0..count).map(|i| column(stmt, i, true)).collect(),
        ))
    });
    let r = reg.clone();
    // One step, which makes all of a write's changes, then [changes, last inserted rowid].
    t.add("sqlite.runNode", move |a| {
        let id = handle(&a, 0)?;
        let stmt = start(&r, id, a.array(1))?;
        step(stmt)?;
        r.borrow().reset(id);
        // SAFETY: a live statement belongs to an open connection.
        let (changes, rowid) = unsafe {
            let db = ffi::sqlite3_db_handle(stmt);
            (
                ffi::sqlite3_changes64(db),
                ffi::sqlite3_last_insert_rowid(db),
            )
        };
        Ok(Val::Array(vec![Val::BigInt(changes), Val::BigInt(rowid)]))
    });
    let r = reg.clone();
    t.add("sqlite.columnOrigins", move |a| {
        let stmt = r.borrow().live_stmt(handle(&a, 0)?)?;
        // SAFETY: `stmt` is live.
        let count = unsafe { ffi::sqlite3_column_count(stmt) };
        Ok(Val::Array((0..count).map(|i| origins(stmt, i)).collect()))
    });
}

fn image(db: *mut ffi::sqlite3, schema: &CStr) -> NativeResult {
    let mut size: i64 = 0;
    // SAFETY: `db` is open; a returned buffer of `size` bytes is ours to free.
    let data = unsafe { ffi::sqlite3_serialize(db, schema.as_ptr(), &mut size, 0) };
    if data.is_null() {
        // A schema without a file yet is empty.
        return match size {
            0 => Ok(Val::Bytes(Vec::new())),
            _ => Err(sqlite_error(db)),
        };
    }
    // SAFETY: as above.
    let bytes = unsafe { std::slice::from_raw_parts(data, size as usize) }.to_vec();
    unsafe { ffi::sqlite3_free(data.cast()) };
    Ok(Val::Bytes(bytes))
}

fn replace(db: *mut ffi::sqlite3, schema: &CStr, bytes: &[u8]) -> NativeResult {
    let len = bytes.len() as i64;
    // SAFETY: the copy is SQLite's own allocation, which FREEONCLOSE hands over on every path.
    let rc = unsafe {
        let owned = ffi::sqlite3_malloc64(bytes.len() as u64).cast::<u8>();
        if owned.is_null() {
            return Err(coded(ffi::SQLITE_NOMEM));
        }
        ptr::copy_nonoverlapping(bytes.as_ptr(), owned, bytes.len());
        let flags = ffi::SQLITE_DESERIALIZE_FREEONCLOSE | ffi::SQLITE_DESERIALIZE_RESIZEABLE;
        ffi::sqlite3_deserialize(db, schema.as_ptr(), owned, len, len, flags)
    };
    if rc != ffi::SQLITE_OK {
        return Err(returned(db, rc));
    }
    Ok(Val::Undefined)
}

fn install_images(t: &mut Table, reg: &Shared) {
    let r = reg.clone();
    t.add("sqlite.image", move |a| {
        let db = r.borrow().open_db(handle(&a, 0)?)?;
        image(db, &c_name(a.str(1)?)?)
    });
    let r = reg.clone();
    // The database becomes `bytes`; its statements are finalized first, for an open cursor would block it.
    t.add("sqlite.replace", move |a| {
        let id = handle(&a, 0)?;
        let db = r.borrow().open_db(id)?;
        let schema = c_name(a.str(1)?)?;
        let mut reg = r.borrow_mut();
        for stmt in reg.stmts_of(id) {
            reg.finalize(stmt, true);
        }
        replace(db, &schema, a.bytes(2)?)
    });
}

fn start_backup(source: *mut ffi::sqlite3, a: &Args<'_>) -> Result<Backup> {
    let (source_name, path, target_name) =
        (c_name(a.str(1)?)?, c_name(a.str(2)?)?, c_name(a.str(3)?)?);
    let flags = ffi::SQLITE_OPEN_READWRITE | ffi::SQLITE_OPEN_CREATE | ffi::SQLITE_OPEN_URI;
    let mut target = ptr::null_mut();
    // SAFETY: valid C strings; `target` receives a connection even on an error.
    let rc = unsafe { ffi::sqlite3_open_v2(path.as_ptr(), &mut target, flags, c"unix".as_ptr()) };
    let mut backup = Backup {
        task: ptr::null_mut(),
        target,
    };
    if rc != ffi::SQLITE_OK {
        return Err(sqlite_error(target));
    }
    // SAFETY: both connections are open.
    backup.task = unsafe {
        ffi::sqlite3_backup_init(target, target_name.as_ptr(), source, source_name.as_ptr())
    };
    if backup.task.is_null() {
        return Err(sqlite_error(target));
    }
    Ok(backup)
}

fn install_backups(t: &mut Table, reg: &Shared) {
    let backups: Backups = Rc::default();
    let (r, all) = (reg.clone(), backups.clone());
    t.add("sqlite.backupStart", move |a| {
        let source = r.borrow().open_db(handle(&a, 0)?)?;
        let backup = start_backup(source, &a)?;
        let mut reg = r.borrow_mut();
        reg.next_id += 1;
        all.borrow_mut().insert(reg.next_id, backup);
        Ok(reg.next_id.into())
    });
    let all = backups.clone();
    // Copies some pages: [result code, all pages, pages left].
    t.add("sqlite.backupStep", move |a| {
        let all = all.borrow();
        let task = all
            .get(&handle(&a, 0)?)
            .ok_or_else(|| throw_error("Invalid backup handle"))?
            .task;
        // SAFETY: `task` is live while it is in the map.
        let (rc, total, left) = unsafe {
            let rc = ffi::sqlite3_backup_step(task, a.i32(1)?);
            (
                rc,
                ffi::sqlite3_backup_pagecount(task),
                ffi::sqlite3_backup_remaining(task),
            )
        };
        Ok(Val::Array(vec![rc.into(), total.into(), left.into()]))
    });
    t.add("sqlite.backupEnd", move |a| {
        backups.borrow_mut().remove(&handle(&a, 0)?);
        Ok(Val::Undefined)
    });
}

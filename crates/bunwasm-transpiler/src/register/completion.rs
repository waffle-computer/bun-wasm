//! Keep the completion of `bun -p` in the record's generator. A declaration or an empty
//! statement leaves the previous value intact. A branch takes its value from the arm run.
//! Never descend into another function or change the evaluation order of the expression.

use bun_alloc::Arena;
use bun_ast::{Ast, E, Expr, Ref, Stmt, StmtData, StmtOrExpr};

pub(super) fn capture(ast: &mut Ast<'_>, arena: &Arena, result: Ref) {
    let mut pass = Completion { arena, result };
    for part in ast.parts.iter_mut().rev() {
        if pass.list(part.stmts.slice_mut()) {
            break;
        }
    }
}

struct Completion<'a> {
    arena: &'a Arena,
    result: Ref,
}

impl Completion<'_> {
    fn list(&mut self, statements: &mut [Stmt]) -> bool {
        statements.iter_mut().rev().any(|stmt| self.statement(stmt))
    }

    fn statement(&mut self, stmt: &mut Stmt) -> bool {
        let target = Expr::init_identifier(self.result, stmt.loc);
        match stmt.data {
            StmtData::SExpr(expr) => *stmt = Stmt::assign(target, expr.value),
            StmtData::SDirective(dir) => {
                let value =
                    Expr::allocate(self.arena, E::String::init(dir.value.slice()), stmt.loc);
                *stmt = Stmt::assign(target, value);
            }
            StmtData::SBlock(block) => return self.list(block.stmts.slice_mut()),
            StmtData::SLabel(mut label) => return self.statement(&mut label.stmt),
            StmtData::SIf(mut branch) => {
                self.statement(&mut branch.yes);
                if let Some(no) = &mut branch.no {
                    self.statement(no);
                }
            }
            StmtData::SFor(mut body) => return self.statement(&mut body.body),
            StmtData::SForOf(mut body) => return self.statement(&mut body.body),
            StmtData::SForIn(mut body) => return self.statement(&mut body.body),
            StmtData::SWhile(mut body) => return self.statement(&mut body.body),
            StmtData::SDoWhile(mut body) => return self.statement(&mut body.body),
            StmtData::STry(mut block) => {
                self.list(block.body.slice_mut());
                if let Some(catch) = &mut block.catch {
                    self.list(catch.body.slice_mut());
                }
            }
            StmtData::SSwitch(switch) => {
                for case in switch.cases.slice_mut() {
                    self.list(case.body.slice_mut());
                }
            }
            StmtData::SExportDefault(mut export) => {
                if let StmtOrExpr::Expr(value) = &mut export.value {
                    *value = Expr::assign(target, *value);
                }
            }
            _ => return false,
        }
        true
    }
}

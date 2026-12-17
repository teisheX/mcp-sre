// Isolated terminal regression harness. Never opens config, database, or users.
#[path = "../src/bin/sre_admin/input.rs"]
mod input;
use input::{field, password};
use mcp_sre::error::Result;

fn main() {
    let result = (|| -> Result<()> {
        field("SRE_PROBE_EMAIL", "E-mail")?;
        field("SRE_PROBE_LOGIN", "Login")?;
        field("SRE_PROBE_NAME", "Nome")?;
        let _hash = password()?;
        Ok(())
    })();
    match result {
        Ok(()) => println!("INPUT_OK"),
        Err(error) => {
            eprintln!("{}", error.message);
            std::process::exit(1);
        }
    }
}

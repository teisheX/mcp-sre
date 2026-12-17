use mcp_sre::error::{AppError, Result};
use std::io::{self, Write};

// rpassword reads /dev/tty, independently of std::io::stdin's buffered reader.
// Hide input BEFORE showing the prompt, and discard pending input (including a
// residual LF after CRLF). Never flush after the password prompt is displayed.
#[cfg(unix)]
fn terminal_password(prompt: &str) -> io::Result<String> {
    use std::{fs::OpenOptions, os::fd::AsRawFd};
    struct RestoreTerminal {
        file: std::fs::File,
        original: libc::termios,
    }
    impl RestoreTerminal {
        fn restore(&self) -> io::Result<()> {
            // SAFETY: the owned terminal fd and initialized termios remain valid.
            if unsafe { libc::tcsetattr(self.file.as_raw_fd(), libc::TCSANOW, &self.original) } != 0
            {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        }
    }
    impl Drop for RestoreTerminal {
        fn drop(&mut self) {
            let _ = self.restore();
        }
    }
    let file = OpenOptions::new().read(true).write(true).open("/dev/tty")?;
    let fd = file.as_raw_fd();
    let mut original = std::mem::MaybeUninit::<libc::termios>::uninit();
    // SAFETY: tcgetattr initializes the supplied structure on success.
    if unsafe { libc::tcgetattr(fd, original.as_mut_ptr()) } != 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: successful tcgetattr initialized original above.
    let original = unsafe { original.assume_init() };
    let guard = RestoreTerminal { file, original };
    let mut hidden = original;
    hidden.c_lflag &= !(libc::ECHO | libc::ECHONL);
    // SAFETY: fd is an open terminal; hidden is initialized.
    if unsafe { libc::tcsetattr(fd, libc::TCSANOW, &hidden) } != 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: discard only unread input on this interactive terminal.
    if unsafe { libc::tcflush(fd, libc::TCIFLUSH) } != 0 {
        return Err(io::Error::last_os_error());
    }
    let result = rpassword::prompt_password(prompt);
    guard.restore()?;
    result
}

#[cfg(not(unix))]
fn terminal_password(prompt: &str) -> io::Result<String> {
    rpassword::prompt_password(prompt)
}

fn validate_password(value: &str) -> Result<()> {
    if value.is_empty() {
        return Err(AppError::bad("Senha não informada: entrada vazia."));
    }
    // str::len is the UTF-8 byte count. Do not trim, truncate or count chars.
    if !(12..=72).contains(&value.len()) {
        return Err(AppError::bad("Senha fora do limite de 12–72 bytes UTF-8."));
    }
    Ok(())
}

fn confirmed_password(mut read: impl FnMut(&str) -> io::Result<String>) -> Result<String> {
    let value =
        read("Nova senha (sem eco, 12–72 bytes; digite após este prompt): ").map_err(|_| {
            AppError::bad("Falha ao ler a senha do terminal. Use SSH interativo com TTY.")
        })?;
    validate_password(&value)?;
    let confirmation = read("Confirme a nova senha (sem eco; digite após este prompt): ")
        .map_err(|_| AppError::bad("Falha ao ler a confirmação da senha do terminal."))?;
    if confirmation.is_empty() {
        return Err(AppError::bad("Confirmação da senha vazia."));
    }
    validate_password(&confirmation)?;
    if value != confirmation {
        return Err(AppError::bad("Senhas diferentes."));
    }
    Ok(value)
}

pub(super) fn password() -> Result<String> {
    let value = confirmed_password(terminal_password)?;
    bcrypt::hash(value, 12).map_err(|_| AppError::internal())
}

pub(super) fn field(env: &str, label: &str) -> Result<String> {
    if let Ok(v) = std::env::var(env) {
        if !v.trim().is_empty() {
            return Ok(v.trim().into());
        }
    }
    print!("{label}: ");
    io::stdout().flush().map_err(|_| AppError::internal())?;
    let mut value = String::new();
    io::stdin()
        .read_line(&mut value)
        .map_err(|_| AppError::internal())?;
    if value.trim().is_empty() {
        return Err(AppError::bad("Campo obrigatório."));
    }
    Ok(value.trim().into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn byte_boundaries_and_unicode_are_preserved() {
        for length in [12, 72] {
            assert!(validate_password(&"a".repeat(length)).is_ok());
        }
        for length in [1, 11, 73] {
            assert!(validate_password(&"a".repeat(length)).is_err());
        }
        assert!(validate_password(&"é".repeat(6)).is_ok());
        assert!(validate_password(&"é".repeat(36)).is_ok());
        assert!(validate_password(&"é".repeat(37)).is_err());
        assert!(validate_password(&" ".repeat(12)).is_ok());
    }

    #[test]
    fn reading_error_empty_and_invalid_size_are_distinct() {
        let read_error = confirmed_password(|_| Err(io::Error::from(io::ErrorKind::UnexpectedEof)))
            .err()
            .unwrap()
            .message;
        let empty = confirmed_password(|_| Ok(String::new()))
            .err()
            .unwrap()
            .message;
        let invalid = confirmed_password(|_| Ok("a".repeat(11)))
            .err()
            .unwrap()
            .message;
        assert!(read_error.contains("Falha ao ler"));
        assert!(empty.contains("entrada vazia"));
        assert!(invalid.contains("12–72 bytes UTF-8"));
        assert_ne!(read_error, empty);
        assert_ne!(empty, invalid);
    }

    #[test]
    fn confirmation_errors_are_not_hashes_or_empty_passwords() {
        for (result, expected) in [
            (
                Err(io::Error::from(io::ErrorKind::PermissionDenied)),
                "Falha ao ler a confirmação",
            ),
            (Ok(String::new()), "Confirmação da senha vazia"),
            (Ok("b".repeat(12)), "Senhas diferentes"),
        ] {
            let mut responses = [Ok("a".repeat(12)), result].into_iter();
            let error = confirmed_password(|_| responses.next().unwrap())
                .err()
                .unwrap();
            assert!(error.message.contains(expected));
        }
    }

    #[test]
    fn confirmation_preserves_exact_bytes_without_trimming() {
        let expected = format!(" {} ", "é".repeat(6));
        let result = confirmed_password(|_| Ok(expected.clone())).unwrap();
        assert!(result.as_bytes() == expected.as_bytes());
    }
}

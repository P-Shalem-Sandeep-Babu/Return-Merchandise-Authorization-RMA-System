package com.intellireturn.rma.security;

import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletResponse;
import java.util.Map;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.MediaType;
import org.springframework.security.config.annotation.method.configuration.EnableMethodSecurity;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter;

@Configuration
@EnableMethodSecurity
public class SecurityConfig {

  @Bean
  SecurityFilterChain securityFilterChain(HttpSecurity http, JwtAuthFilter jwtFilter, ObjectMapper mapper) throws Exception {
    http
        .csrf(csrf -> csrf.disable())
        .sessionManagement(sm -> sm.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
        .exceptionHandling(eh -> eh
            .authenticationEntryPoint((req, res, ex) -> {
              res.setStatus(HttpServletResponse.SC_UNAUTHORIZED);
              res.setContentType(MediaType.APPLICATION_JSON_VALUE);
              mapper.writeValue(res.getOutputStream(), Map.of(
                  "error", "Unauthorized",
                  "message", "Missing or invalid authentication token."
              ));
            })
            .accessDeniedHandler((req, res, ex) -> {
              res.setStatus(HttpServletResponse.SC_FORBIDDEN);
              res.setContentType(MediaType.APPLICATION_JSON_VALUE);
              mapper.writeValue(res.getOutputStream(), Map.of(
                  "error", "Forbidden",
                  "message", "You do not have permission to access this portal resource."
              ));
            })
        )
        .authorizeHttpRequests(auth -> auth
            .requestMatchers(
                "/", "/index.html", "/css/**", "/js/**", "/images/**", "/assets/**", "/src/assets/**",
                "/api/health", "/api/bootstrap", "/api/auth/**", "/api/shop/**",
                "/api/docs", "/api/docs/**", "/api/openapi.json", "/swagger-ui/**", "/v3/api-docs/**"
            ).permitAll()
            .requestMatchers("/api/uploads/**").authenticated()
            .requestMatchers("/api/customer/rma/*/slip").hasAnyRole("CUSTOMER", "SUPPORT_AGENT", "ADMIN", "WAREHOUSE_OPS")
            .requestMatchers("/api/customer/**").hasRole("CUSTOMER")
            .requestMatchers("/api/admin/**").hasAnyRole("SUPPORT_AGENT", "ADMIN")
            .requestMatchers("/api/warehouse/**").hasAnyRole("WAREHOUSE_OPS", "ADMIN")
            .requestMatchers("/api/notifications/**").authenticated()
            .anyRequest().authenticated()
        )
        .addFilterBefore(jwtFilter, UsernamePasswordAuthenticationFilter.class);

    return http.build();
  }
}
